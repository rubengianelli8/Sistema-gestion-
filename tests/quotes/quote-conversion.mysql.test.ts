import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PaymentMethod, PrismaClient, QuoteStatus, UserRole } from "@prisma/client";
import { TenantError } from "@/lib/tenant-scope";

const databaseName = "corralon_quote_conversion_test";

function connectionOptions(raw: string | undefined) {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "mysql:" ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.pathname !== `/${databaseName}` || url.search || url.hash
    ) return;
    return {
      host: url.hostname === "[::1]" ? "::1" : url.hostname,
      port: url.port ? Number(url.port) : 3306,
      database: databaseName,
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      connectionLimit: 1,
    };
  } catch {
    // URL inválida. No incluir su contenido en la salida de la prueba.
    return;
  }
}

async function confirmDatabase(db: PrismaClient) {
  const [destination] = await db.$queryRaw<{ name: string | null }[]>`SELECT DATABASE() AS name`;
  return destination?.name === databaseName;
}

async function cleanup(db: PrismaClient, businessId: number) {
  await db.$transaction(async (tx) => {
    await tx.quote.deleteMany({ where: { businessId } });
    await tx.sale.deleteMany({ where: { Branch: { businessId } } });
    await tx.product.deleteMany({ where: { businessId } });
    await tx.client.deleteMany({ where: { businessId } });
    await tx.user.deleteMany({ where: { businessId } });
    await tx.branch.deleteMany({ where: { businessId } });
    await tx.business.delete({ where: { id: businessId } });
  });
}

test("[MySQL real] la doble confirmación solapada crea una sola venta y deja ocho unidades", async (t) => {
  const options = connectionOptions(process.env.TEST_DATABASE_URL);
  if (!options) {
    t.skip(`Requiere TEST_DATABASE_URL con una URL MySQL local para ${databaseName}, sin opciones`);
    return;
  }

  const first = new PrismaClient({
    adapter: new PrismaMariaDb(options),
    transactionOptions: { timeout: 20_000 },
  });
  const second = new PrismaClient({
    adapter: new PrismaMariaDb(options),
    transactionOptions: { timeout: 20_000 },
  });
  let businessId: number | undefined;
  let phase = "comprobar las conexiones";

  try {
    try {
      const destinations = await Promise.all([confirmDatabase(first), confirmDatabase(second)]);
      if (!destinations.every(Boolean)) {
        t.skip("SELECT DATABASE() no confirmó la base de pruebas en ambas conexiones");
        return;
      }
      await first.quote.findMany({ take: 1, include: { items: true } });
      await first.sale.findMany({ take: 1, include: { items: true } });
    } catch {
      t.skip(`No se pudo confirmar que ${databaseName} esté accesible y preparada`);
      return;
    }

    phase = "preparar los datos de prueba";
    const { QuoteRepository } = await import("@/repositories/quote.repository");
    const suffix = randomUUID();
    const business = await first.business.create({ data: { nombre: `test-quote-conversion-${suffix}` } });
    businessId = business.id;
    const branch = await first.branch.create({ data: { businessId, number: 1 } });
    const seller = await first.user.create({
      data: { businessId, name: "Vendedor de prueba", email: `${suffix}@test.invalid`, password: "test", rol: UserRole.VENDEDOR },
    });
    const client = await first.client.create({
      data: { businessId, nombre: "Cliente de prueba", dni: suffix, telefono: "", direccion: "", activo: true },
    });
    const product = await first.product.create({
      data: { businessId, branchId: branch.id, nombre: "Producto de prueba", precio: 10, stock: 10 },
    });
    const context = { businessId, branchId: branch.id, userId: seller.id, userName: seller.name, rol: seller.rol };
    const quote = await new QuoteRepository(first).create(context, {
      clienteId: client.id, validezDias: 15, items: [{ productoId: product.id, cantidad: 2 }],
    });

    phase = "confirmar el presupuesto en paralelo";
    const { promise: bothRead, resolve: release, reject: abort } = Promise.withResolvers<void>();
    let reads = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function synchronizedClient(db: PrismaClient) {
      const extended = db.$extends({
        query: {
          quote: {
            async findFirst({ args, query }) {
              const result = await query(args);
              assert.equal(result?.id, quote.id);
              assert.equal(result?.estado, QuoteStatus.PENDIENTE);
              if (++reads === 1) {
                timer = setTimeout(() => abort(new Error("Ambas transacciones deben leer el presupuesto")), 8_000);
              } else {
                release();
              }
              await bothRead;
              return result;
            },
          },
        },
      });
      // La extensión conserva las operaciones reales y solo sincroniza sus lecturas.
      return extended as unknown as PrismaClient;
    }
    const outcomes = await Promise.allSettled([first, second].map((db) =>
      new QuoteRepository(synchronizedClient(db)).convertToSale(context, quote.id, PaymentMethod.EFECTIVO),
    )).finally(() => clearTimeout(timer));

    assert.equal(reads, 2, "Las dos transacciones debían leer el presupuesto aún pendiente");
    const successful = outcomes.filter((result) => result.status === "fulfilled");
    const rejected = outcomes.filter((result) => result.status === "rejected");
    assert.equal(successful.length, 1);
    assert.equal(rejected.length, 1);
    const rejection: unknown = rejected[0].reason;
    assert.ok(rejection instanceof TenantError, "Se esperaba el rechazo de negocio de la segunda confirmación");
    assert.equal(rejection.message, "El presupuesto ya fue convertido o cambió de estado. Actualizá el listado.");

    phase = "comprobar los datos guardados";
    const sales = await first.sale.findMany({ where: { branchId: branch.id }, select: { id: true } });
    assert.deepEqual(sales, [{ id: successful[0].value.id }]);
    const converted = await first.quote.findUniqueOrThrow({ where: { id: quote.id } });
    assert.equal(converted.estado, QuoteStatus.CONVERTIDO);
    assert.equal(converted.convertidoAVentaId, sales[0].id);
    assert.equal((await first.product.findUniqueOrThrow({ where: { id: product.id } })).stock, 8);
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    throw new Error(`Falló la prueba MySQL al ${phase}. Se omitió el error del driver para proteger las credenciales.`);
  } finally {
    try {
      if (businessId !== undefined) await cleanup(first, businessId);
    } catch {
      throw new Error(`No se pudieron limpiar los datos de la prueba del negocio #${businessId}`);
    } finally {
      const disconnects = await Promise.allSettled([first.$disconnect(), second.$disconnect()]);
      if (disconnects.some((result) => result.status === "rejected")) {
        throw new Error("No se pudieron cerrar las conexiones de prueba");
      }
    }
  }
});
