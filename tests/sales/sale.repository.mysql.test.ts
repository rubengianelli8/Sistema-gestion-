import assert from "node:assert/strict";
import test from "node:test";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PaymentMethod, PrismaClient, SaleStatus, UserRole } from "@prisma/client";
import { TenantError } from "@/lib/tenant-scope";
import { SaleRepository } from "@/repositories/sale.repository";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const databaseName = "corralon_sales_test";
const skipReason = !testDatabaseUrl && `Requiere TEST_DATABASE_URL para la base MySQL local ${databaseName}`;

async function withTestBusiness(run: (db: PrismaClient, businessId: number, suffix: string) => Promise<void>) {
  assert.ok(testDatabaseUrl, "Falta TEST_DATABASE_URL");
  const url = new URL(testDatabaseUrl);
  assert.ok(
    url.protocol === "mysql:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    url.pathname === `/${databaseName}` && !url.search && !url.hash,
    `TEST_DATABASE_URL debe apuntar a MySQL local y a la base exacta ${databaseName}, sin opciones en la URL`,
  );
  const db = new PrismaClient({ adapter: new PrismaMariaDb({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    database: databaseName,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  }) });
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  try {
    const [destination] = await db.$queryRaw<{ name: string | null }[]>`SELECT DATABASE() AS name`;
    assert.equal(destination?.name, databaseName, "MySQL no seleccionó la base de pruebas esperada");
    const business = await db.business.create({ data: { nombre: `test-sales-${suffix}` } });
    try {
      await run(db, business.id, suffix);
    } finally {
      await cleanupBusiness(db, business.id);
    }
  } finally {
    await db.$disconnect();
  }
}

function assertOneSuccessAndExpectedRejection(results: PromiseSettledResult<unknown>[], message: string) {
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(rejected.length, 1);
  const { reason } = rejected[0];
  assert.ok(reason instanceof TenantError, "Se esperaba un rechazo de Ventas");
  assert.equal(reason.message, message);
}

test("[MySQL real] ventas simultáneas no dejan stock negativo", { skip: skipReason }, async () => {
  await withTestBusiness(async (db, businessId, suffix) => {
    const branch = await db.branch.create({ data: { number: 1, businessId } });
    const seller = await db.user.create({ data: {
      email: `seller-${suffix}@test.invalid`, name: "Seller", password: "test",
      rol: UserRole.VENDEDOR, businessId,
    } });
    const product = await db.product.create({ data: {
      nombre: "Producto", precio: 10, stock: 5,
      branchId: branch.id, businessId,
    } });
    const context = {
      userId: seller.id, userName: seller.name, businessId,
      branchId: branch.id, rol: seller.rol,
    };
    const repository = new SaleRepository(db);
    const results = await Promise.allSettled([
      repository.create(context, { metodoPago: PaymentMethod.EFECTIVO, items: [{ productoId: product.id, cantidad: 4 }] }),
      repository.create(context, { metodoPago: PaymentMethod.EFECTIVO, items: [{ productoId: product.id, cantidad: 4 }] }),
    ]);

    assertOneSuccessAndExpectedRejection(results, `Stock insuficiente para ${product.nombre}`);
    assert.equal(await db.sale.count({ where: { branchId: branch.id } }), 1);
    assert.equal((await db.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 1);
  });
});

test("[MySQL real] anulaciones simultáneas reponen una sola vez", { skip: skipReason }, async () => {
  await withTestBusiness(async (db, businessId, suffix) => {
    const branch = await db.branch.create({ data: { number: 1, businessId } });
    const seller = await db.user.create({ data: {
      email: `seller-cancel-${suffix}@test.invalid`, name: "Seller", password: "test",
      rol: UserRole.VENDEDOR, businessId,
    } });
    const product = await db.product.create({ data: {
      nombre: "Producto", precio: 10, stock: 3,
      branchId: branch.id, businessId,
    } });
    const sale = await db.sale.create({ data: {
      vendedorId: seller.id, branchId: branch.id, total: 20,
      metodoPago: PaymentMethod.EFECTIVO, estado: SaleStatus.COMPLETADA,
      items: { create: { productoId: product.id, cantidad: 2, precioUnitario: 10, subtotal: 20, porcentajeGanancia: 0, ganancia_neta: 0 } },
    } });
    const context = {
      userId: seller.id, userName: seller.name, businessId,
      branchId: branch.id, rol: seller.rol,
    };
    const repository = new SaleRepository(db);
    const results = await Promise.allSettled([
      repository.cancel(context, sale.id),
      repository.cancel(context, sale.id),
    ]);

    assertOneSuccessAndExpectedRejection(results, "La venta ya está anulada");
    assert.equal((await db.sale.findUniqueOrThrow({ where: { id: sale.id } })).estado, SaleStatus.ANULADA);
    assert.equal((await db.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 5);
  });
});

async function cleanupBusiness(db: PrismaClient, businessId: number) {
  await db.sale.deleteMany({ where: { Branch: { businessId } } });
  await db.product.deleteMany({ where: { businessId } });
  await db.client.deleteMany({ where: { businessId } });
  await db.user.deleteMany({ where: { businessId } });
  await db.branch.deleteMany({ where: { businessId } });
  await db.business.delete({ where: { id: businessId } });
}
