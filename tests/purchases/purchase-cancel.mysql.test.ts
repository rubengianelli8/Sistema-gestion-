import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient, PurchaseStatus, UserRole } from "@prisma/client";
import { TenantError, type BranchContext } from "@/lib/tenant-scope";
import { PurchaseRepository } from "@/repositories/purchase.repository";

const databaseName = "corralon_purchase_cancel_test";
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

test("[MySQL] dos anulaciones solapadas descuentan el stock una sola vez", {
  skip: !testDatabaseUrl && `Requiere TEST_DATABASE_URL para MySQL local en ${databaseName}`,
  timeout: 30_000,
}, async () => {
  assert.ok(testDatabaseUrl && URL.canParse(testDatabaseUrl), "TEST_DATABASE_URL inválida");
  const url = new URL(testDatabaseUrl);
  assert.ok(
    url.protocol === "mysql:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname) &&
      url.pathname === `/${databaseName}` && !/[?#]/.test(testDatabaseUrl),
    `TEST_DATABASE_URL debe usar MySQL local y la base exacta ${databaseName}, sin opciones`,
  );
  const options = {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: databaseName,
    connectionLimit: 1,
  };
  const firstDb = new PrismaClient({ adapter: new PrismaMariaDb(options) });
  const secondDb = new PrismaClient({ adapter: new PrismaMariaDb(options) });

  try {
    const [firstDestination, secondDestination] = await Promise.all([firstDb, secondDb].map(async (db) => {
      const [destination] = await db.$queryRaw<{ name: string | null; connectionId: bigint }[]>`
        SELECT DATABASE() AS name, CONNECTION_ID() AS connectionId
      `;
      assert.equal(destination?.name, databaseName);
      assert.ok(destination.connectionId);
      return destination;
    }));
    assert.notEqual(firstDestination.connectionId, secondDestination.connectionId);

    const suffix = randomUUID();
    const fixture = await firstDb.$transaction(async (tx) => {
      const business = await tx.business.create({ data: { nombre: `test-purchase-${suffix}` } });
      const businessId = business.id;
      const branch = await tx.branch.create({ data: { businessId } });
      const user = await tx.user.create({ data: {
        name: "Compras", email: `${suffix}@test.invalid`, password: "test", rol: UserRole.ADMIN, businessId,
      } });
      const supplier = await tx.supplier.create({ data: { nombre: "Proveedor", businessId } });
      const product = await tx.product.create({ data: {
        nombre: "Producto", precio: 10, stock: 10, businessId, branchId: branch.id,
      } });
      const purchase = await tx.purchase.create({ data: {
        branchId: branch.id, proveedorId: supplier.id, total: 20,
        estado: PurchaseStatus.RECIBIDA, fechaRecepcion: new Date(),
        items: { create: {
          productoId: product.id, productoNombre: product.nombre,
          cantidad: 2, precioUnitario: 10, subtotal: 20,
        } },
      } });
      return { business, branch, user, supplier, product, purchase };
    });

    const { business, branch, user, supplier, product, purchase } = fixture;
    try {
      const context: BranchContext = {
        businessId: business.id, branchId: branch.id, userId: user.id, userName: user.name, rol: user.rol,
      };
      const firstUpdated = Promise.withResolvers<void>();
      const secondUpdating = Promise.withResolvers<void>();
      const firstClient = firstDb.$extends({ query: { purchase: {
        async updateMany({ args, query }) {
          const result = await query(args);
          // Mantiene abierto el primer bloqueo hasta que la segunda transacción intenta actualizar.
          firstUpdated.resolve();
          await secondUpdating.promise;
          return result;
        },
      } } });
      const secondClient = secondDb.$extends({ query: { purchase: {
        async updateMany({ args, query }) {
          // Prisma inicia la consulta al consumir su promesa.
          const pending = query(args).then((result) => result);
          secondUpdating.resolve();
          return pending;
        },
      } } });
      const first = new PurchaseRepository(firstClient as unknown as PrismaClient);
      const second = new PurchaseRepository(secondClient as unknown as PrismaClient);

      const firstAttempt = first.cancel(purchase.id, context).finally(() => firstUpdated.resolve());
      const secondAttempt = firstUpdated.promise
        .then(() => second.cancel(purchase.id, context))
        .finally(() => secondUpdating.resolve());
      const [winner, loser] = await Promise.allSettled([firstAttempt, secondAttempt]);

      assert.equal(winner.status, "fulfilled");
      assert.equal(winner.value.estado, PurchaseStatus.CANCELADA);
      assert.equal(loser.status, "rejected");
      assert.ok(loser.reason instanceof TenantError);
      assert.equal(loser.reason.message, "La compra ya está anulada");

      assert.equal((await firstDb.purchase.findUniqueOrThrow({ where: { id: purchase.id } })).estado, PurchaseStatus.CANCELADA);
      assert.equal((await firstDb.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 8);
    } finally {
      await firstDb.$transaction(async (tx) => {
        await tx.purchase.delete({ where: { id: purchase.id } });
        await tx.product.delete({ where: { id: product.id } });
        await tx.supplier.delete({ where: { id: supplier.id } });
        await tx.user.delete({ where: { id: user.id } });
        await tx.branch.delete({ where: { id: branch.id } });
        await tx.business.delete({ where: { id: business.id } });
      });
    }
  } finally {
    await Promise.all([firstDb.$disconnect(), secondDb.$disconnect()]);
  }
});
