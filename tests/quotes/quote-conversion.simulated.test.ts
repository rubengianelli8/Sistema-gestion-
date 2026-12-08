import assert from "node:assert/strict";
import test from "node:test";
import { PaymentMethod, QuoteStatus, UserRole, type Prisma } from "@prisma/client";
import { QuoteRepository } from "@/repositories/quote.repository";

const context = { userId: 10, userName: "Vendedor", businessId: 1, branchId: 11, rol: UserRole.VENDEDOR };
const quoteId = 500;
const method = PaymentMethod.TRANSFERENCIA;

function fixture({
  status = QuoteStatus.PENDIENTE as QuoteStatus,
  ageInDays = 0,
  secondStock = 5,
  failSale = false,
  clientActive = true,
  productInBranch = true,
} = {}) {
  const quote = {
    id: quoteId,
    clienteId: 100,
    vendedorId: 99,
    estado: status,
    convertidoAVentaId: status === QuoteStatus.CONVERTIDO ? 700 : null,
    fecha: new Date(Date.now() - ageInDays * 86_400_000),
    validezDias: 15,
    total: 28,
    notas: "Nota",
    items: [
      { productoId: 200, cantidad: 2, precioUnitario: 10.25, subtotal: 20.5 },
      { productoId: 201, cantidad: 3, precioUnitario: 2.5, subtotal: 7.5 },
    ],
  };
  const catalog = [
    { id: 200, nombre: "Producto A", precio: 500, stock: 5, branchId: 11, businessId: 1 },
    { id: 201, nombre: "Producto B", precio: 800, stock: secondStock, branchId: productInBranch ? 11 : 12, businessId: 1 },
  ];
  const sales: Prisma.SaleUncheckedCreateInput[] = [];
  let attempts = 0;
  let decrements = 0;
  const matchesQuote = (where: Prisma.QuoteWhereInput) =>
    where.id === quoteId && where.businessId === 1 && where.branchId === 11 &&
    (where.branch as Prisma.BranchWhereInput)?.businessId === 1;
  const db = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      let claimed = false;
      const oldQuote = { ...quote };
      const oldStock = catalog.map((product) => product.stock);
      const oldSalesLength = sales.length;
      const tx = {
        quote: {
          findFirst: async ({ where }: Prisma.QuoteFindFirstArgs) =>
            where && matchesQuote(where) ? { ...quote } : null,
          updateMany: async ({ where, data }: Prisma.QuoteUpdateManyArgs) => {
            attempts++;
            if (!where || !matchesQuote(where) || where.convertidoAVentaId !== quote.convertidoAVentaId ||
              where.validezDias !== quote.validezDias ||
              !((where.estado as { in: QuoteStatus[] }).in.includes(quote.estado)) ||
              quote.fecha <= (where.fecha as { gt: Date }).gt) return { count: 0 };
            claimed = true;
            quote.estado = data.estado as QuoteStatus;
            return { count: 1 };
          },
          update: async ({ where, data }: Prisma.QuoteUpdateArgs) => {
            assert.ok(claimed && matchesQuote(where));
            quote.convertidoAVentaId = data.convertidoAVentaId as number;
            return { id: quote.id };
          },
        },
        client: {
          findFirst: async ({ where }: Prisma.ClientFindFirstArgs) =>
            where?.id === quote.clienteId && where.businessId === 1 && where.activo === true && clientActive
              ? { id: quote.clienteId } : null,
        },
        product: {
          findMany: async ({ where }: Prisma.ProductFindManyArgs) => catalog.filter((product) =>
            product.businessId === where?.businessId && product.branchId === where.branchId &&
            (where.id as { in: number[] }).in.includes(product.id)),
          updateMany: async ({ where, data }: Prisma.ProductUpdateManyArgs) => {
            assert.ok(claimed);
            const product = catalog.find((row) =>
              row.id === where?.id && row.businessId === where.businessId && row.branchId === where.branchId &&
              row.stock >= (where.stock as { gte: number }).gte);
            if (!product) return { count: 0 };
            product.stock -= (data.stock as { decrement: number }).decrement;
            decrements++;
            return { count: 1 };
          },
        },
        sale: {
          create: async ({ data }: { data: Prisma.SaleUncheckedCreateInput }) => {
            assert.ok(claimed);
            if (failSale) throw new Error("Fallo al crear venta");
            sales.push(data);
            return { id: 700 };
          },
        },
      };
      try {
        return await work(tx);
      } catch (error) {
        if (claimed) {
          Object.assign(quote, oldQuote);
          catalog.forEach((product, index) => { product.stock = oldStock[index]; });
          sales.length = oldSalesLength;
        }
        throw error;
      }
    },
  };
  return {
    repository: new QuoteRepository(db as never), quote, catalog, sales,
    get attempts() { return attempts; },
    get decrements() { return decrements; },
  };
}

test("[simulada] convierte un pendiente con importes guardados aunque el catálogo tenga otros precios", async () => {
  const f = fixture();
  assert.deepEqual(await f.repository.convertToSale(context, quoteId, method), { id: 700 });
  assert.equal(f.quote.estado, QuoteStatus.CONVERTIDO);
  assert.equal(f.quote.convertidoAVentaId, 700);
  assert.deepEqual(f.catalog.map(({ stock }) => stock), [3, 2]);
  assert.deepEqual(f.sales[0], {
    clienteId: 100, vendedorId: 10, branchId: 11, metodoPago: method, notas: "Nota", total: 28,
    items: {
      create: f.quote.items.map((item) => ({
        ...item, porcentajeGanancia: 0, ganancia_neta: 0, porcentajeDescuento: 0,
      })),
    },
  });
});

test("[simulada] stock insuficiente revierte el primer descuento y la reserva", async () => {
  const f = fixture({ secondStock: 2 });
  await assert.rejects(f.repository.convertToSale(context, quoteId, method), /Stock insuficiente para Producto B/);
  assert.equal(f.decrements, 1);
  assert.deepEqual(f.catalog.map(({ stock }) => stock), [5, 2]);
  assert.equal(f.quote.estado, QuoteStatus.PENDIENTE);
  assert.equal(f.quote.convertidoAVentaId, null);
  assert.equal(f.sales.length, 0);
});

test("[simulada] un fallo al crear la venta revierte los descuentos y recupera el estado aprobado", async () => {
  const f = fixture({ failSale: true, status: QuoteStatus.APROBADO });
  await assert.rejects(f.repository.convertToSale(context, quoteId, method), /Fallo al crear venta/);
  assert.equal(f.decrements, 2);
  assert.deepEqual(f.catalog.map(({ stock }) => stock), [5, 5]);
  assert.equal(f.quote.estado, QuoteStatus.APROBADO);
  assert.equal(f.quote.convertidoAVentaId, null);
  assert.equal(f.sales.length, 0);
});

test("[simulada] dos confirmaciones del mismo aprobado solo crean una venta", async () => {
  const f = fixture({ status: QuoteStatus.APROBADO });
  const results = await Promise.allSettled([
    f.repository.convertToSale(context, quoteId, method),
    f.repository.convertToSale(context, quoteId, method),
  ]);
  assert.equal(f.attempts, 2);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.match(rejected?.reason.message ?? "", /ya fue convertido/);
  assert.equal(f.sales.length, 1);
  assert.equal(f.quote.convertidoAVentaId, 700);
  assert.deepEqual(f.catalog.map(({ stock }) => stock), [3, 2]);
});

test("[simulada] otra sucursal u otro negocio no pueden convertir el presupuesto", async () => {
  const f = fixture();
  for (const otherContext of [{ ...context, branchId: 12 }, { ...context, businessId: 2 }]) {
    await assert.rejects(f.repository.convertToSale(otherContext, quoteId, method), /Presupuesto no encontrado/);
  }
  assert.equal(f.attempts, 0);
  assert.equal(f.decrements, 0);
  assert.equal(f.sales.length, 0);
});

test("[simulada] rechaza estados bloqueados, vencimiento, cliente inactivo y producto fuera de sucursal", async () => {
  const cases = [
    [fixture({ status: QuoteStatus.RECHAZADO }), /rechazado/],
    [fixture({ status: QuoteStatus.CONVERTIDO }), /ya fue convertido/],
    [fixture({ ageInDays: 15 }), /vencido/],
    [fixture({ clientActive: false }), /Cliente no encontrado o inactivo/],
    [fixture({ productInBranch: false }), /Producto no encontrado en la sucursal/],
  ] as const;
  for (const [f, error] of cases) {
    const initialStatus = f.quote.estado;
    await assert.rejects(f.repository.convertToSale(context, quoteId, method), error);
    assert.equal(f.quote.estado, initialStatus);
    assert.equal(f.decrements, 0);
    assert.equal(f.sales.length, 0);
  }
});
