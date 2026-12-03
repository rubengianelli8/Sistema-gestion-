import assert from "node:assert/strict";
import test from "node:test";
import { PaymentMethod, SaleStatus, UserRole } from "@prisma/client";
import type { BranchContext } from "@/lib/tenant-scope";
import { SaleRepository } from "@/repositories/sale.repository";

const context: BranchContext = Object.freeze({
  userId: 10,
  userName: "Vendedor Uno",
  businessId: 1,
  branchId: 11,
  rol: UserRole.VENDEDOR,
});

const input = {
  metodoPago: PaymentMethod.EFECTIVO,
  items: [{ productoId: 100, cantidad: 2 }],
};

function saleRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 500,
    clienteId: null,
    vendedorId: context.userId,
    total: 20,
    estado: SaleStatus.COMPLETADA,
    metodoPago: PaymentMethod.EFECTIVO,
    notas: null,
    fecha: new Date("2026-01-01T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    branchId: context.branchId,
    items: [],
    ...overrides,
  };
}

test("[simulada] aísla dos negocios y dos sucursales y oculta relaciones históricas ajenas", async () => {
  let saleWhere: unknown;
  const records = [
    { businessId: 1, branchId: 11, row: saleRow({
      clienteId: 99,
      vendedorId: 98,
      items: [{ productoId: 97 }],
    }) },
    { businessId: 1, branchId: 12, row: saleRow({ id: 501, branchId: 12 }) },
    { businessId: 2, branchId: 21, row: saleRow({ id: 502, branchId: 21 }) },
  ];
  const db = {
    sale: {
      findMany: async ({ where }: { where: { branchId: number; Branch: { businessId: number } } }) => {
        saleWhere = where;
        return records
          .filter((record) => record.branchId === where.branchId && record.businessId === where.Branch.businessId)
          .map((record) => record.row);
      },
    },
    client: { findMany: async () => [] },
    user: { findMany: async () => [] },
    product: { findMany: async () => [] },
  };
  const repository = new SaleRepository(db as never);

  const [sale] = await repository.findAll(context);

  assert.deepEqual(saleWhere, {
    branchId: 11,
    Branch: { businessId: 1 },
  });
  assert.equal(sale.cliente, null);
  assert.equal(sale.clienteId, null);
  assert.equal(sale.vendedor, null);
  assert.equal(sale.vendedorId, null);
  assert.equal(sale.items[0].producto, null);
  assert.equal(sale.items[0].productoId, null);
  assert.equal(sale.id, 500);
});

test("[simulada] el detalle usa el mismo alcance de negocio y sucursal", async () => {
  let saleWhere: unknown;
  const db = {
    sale: {
      findFirst: async ({ where }: { where: unknown }) => {
        saleWhere = where;
        return null;
      },
    },
  };
  const repository = new SaleRepository(db as never);
  assert.equal(await repository.findById(context, 500), null);
  assert.deepEqual(saleWhere, {
    id: 500,
    branchId: 11,
    Branch: { businessId: 1 },
  });
});

test("[simulada] rechaza un cliente ajeno o inactivo antes de crear", async () => {
  let created = false;
  const tx = {
    client: { findFirst: async () => null },
    sale: { create: async () => { created = true; } },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new SaleRepository(db as never);

  await assert.rejects(
    repository.create(context, { ...input, clienteId: 999 }),
    /Cliente no encontrado o inactivo/,
  );
  assert.equal(created, false);
});

test("[simulada] suma productos repetidos y comprueba el stock total al escribir", async () => {
  let requiredStock: number | undefined;
  let created = false;
  const tx = {
    client: { findFirst: async () => null },
    product: {
      findMany: async () => [{
        id: 100, nombre: "Producto", precio: 7, stock: 5,
        branchId: context.branchId, businessId: context.businessId,
      }],
      updateMany: async ({ where }: { where: { stock: { gte: number } } }) => {
        requiredStock = where.stock.gte;
        return { count: 0 };
      },
    },
    sale: { create: async () => { created = true; } },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new SaleRepository(db as never);

  await assert.rejects(
    repository.create(context, {
      ...input,
      items: [
        { productoId: 100, cantidad: 3 },
        { productoId: 100, cantidad: 3 },
      ],
    }),
    /Stock insuficiente/,
  );
  assert.equal(requiredStock, 6);
  assert.equal(created, false);
});

test("[simulada] calcula precio, total, vendedor y sucursal desde base/contexto", async () => {
  let createData: Record<string, unknown> | undefined;
  const created = saleRow({
    total: 25,
    items: [{ productoId: 100, cantidad: 2, precioUnitario: 12.5, subtotal: 25 }],
  });
  const tx = {
    client: { findFirst: async () => null },
    product: {
      findMany: async () => [{
        id: 100, nombre: "Producto", precio: 12.5, stock: 9,
        branchId: context.branchId, businessId: context.businessId,
      }],
      updateMany: async () => ({ count: 1 }),
    },
    sale: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createData = data;
        return created;
      },
    },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new SaleRepository(db as never);
  await repository.create(context, input);

  assert.equal(createData?.vendedorId, context.userId);
  assert.equal(createData?.branchId, context.branchId);
  assert.equal(createData?.total, 25);
  assert.deepEqual(createData?.items, {
    create: [{
      productoId: 100,
      cantidad: 2,
      precioUnitario: 12.5,
      subtotal: 25,
      porcentajeGanancia: 0,
      ganancia_neta: 0,
      porcentajeDescuento: 0,
    }],
  });
});

test("[simulada] revierte el stock si falla la creación de la venta", async () => {
  let stock = 5;
  const tx = {
    client: { findFirst: async () => null },
    product: {
      findMany: async () => [{
        id: 100, nombre: "Producto", precio: 10, stock,
        branchId: context.branchId, businessId: context.businessId,
      }],
      updateMany: async ({ where }: { where: { stock: { gte: number } } }) => {
        if (stock < where.stock.gte) return { count: 0 };
        stock -= where.stock.gte;
        return { count: 1 };
      },
    },
    sale: { create: async () => { throw new Error("fallo inducido"); } },
  };
  const db = {
    $transaction: async (work: (value: typeof tx) => unknown) => {
      const before = stock;
      try { return await work(tx); } catch (error) { stock = before; throw error; }
    },
  };
  const repository = new SaleRepository(db as never);

  await assert.rejects(repository.create(context, input), /fallo inducido/);
  assert.equal(stock, 5);
});

test("[simulada] dos anulaciones reponen el stock una sola vez", async () => {
  let status: SaleStatus = SaleStatus.COMPLETADA;
  let stock = 3;
  const row = saleRow({ clienteId: 99, vendedorId: 98, items: [{ productoId: 100, cantidad: 2 }] });
  const tx = {
    client: { findMany: async () => [] },
    user: { findMany: async () => [] },
    sale: {
      findFirst: async () => ({ ...row, estado: status }),
      updateMany: async () => {
        if (status === SaleStatus.ANULADA) return { count: 0 };
        status = SaleStatus.ANULADA;
        return { count: 1 };
      },
    },
    product: {
      findMany: async () => [{ id: 100 }],
      updateMany: async ({ data }: { data: { stock: { increment: number } } }) => {
        stock += data.stock.increment;
        return { count: 1 };
      },
    },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new SaleRepository(db as never);

  const cancelled = await repository.cancel(context, 500);
  assert.equal(cancelled.estado, SaleStatus.ANULADA);
  assert.equal(cancelled.clienteId, null);
  assert.equal(cancelled.vendedorId, null);
  assert.equal(cancelled.items[0].productoId, 100);
  await assert.rejects(repository.cancel(context, 500), /ya está anulada/);
  assert.equal(stock, 5);
});
