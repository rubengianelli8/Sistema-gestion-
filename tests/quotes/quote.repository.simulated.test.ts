import assert from "node:assert/strict";
import test from "node:test";
import { QuoteStatus, UserRole } from "@prisma/client";
import type { BranchContext } from "@/lib/tenant-scope";
import { QuoteRepository } from "@/repositories/quote.repository";

const context: BranchContext = Object.freeze({
  userId: 10,
  userName: "Vendedor Uno",
  businessId: 1,
  branchId: 11,
  rol: UserRole.VENDEDOR,
});
const otherBranch = Object.freeze({ ...context, branchId: 12 });
const otherBusiness = Object.freeze({ ...context, businessId: 2, branchId: 21 });

const input = {
  clienteId: 100,
  total: 0,
  validezDias: 15,
  items: [{ productoId: 200, productoNombre: "Producto", cantidad: 2, precioUnitario: 0, subtotal: 0 }],
};

function listRow(id: number, clienteId: number, vendedorId: number) {
  return {
    id,
    clienteId,
    vendedorId,
    total: 0,
    estado: QuoteStatus.PENDIENTE,
    fecha: new Date("2026-12-04T00:00:00Z"),
  };
}

function detailRow(id = 500) {
  return {
    ...listRow(id, 100, context.userId),
    validezDias: 15,
    notas: null,
    items: [{ productoId: 200, cantidad: 2, precioUnitario: 0, subtotal: 0 }],
  };
}

test("[simulada] listado y detalle aíslan dos negocios y dos sucursales del mismo negocio", async () => {
  const rows = [
    { businessId: 1, branchId: 11, quote: listRow(501, 100, 10) },
    { businessId: 1, branchId: 12, quote: listRow(502, 101, 11) },
    { businessId: 2, branchId: 21, quote: listRow(503, 102, 12) },
  ];
  const seenListScopes: unknown[] = [];
  const seenDetailScopes: unknown[] = [];
  const db = {
    quote: {
      findMany: async ({ where }: { where: { businessId: number; branchId: number } }) => {
        seenListScopes.push(where);
        return rows
          .filter((row) => row.businessId === where.businessId && row.branchId === where.branchId)
          .map((row) => row.quote);
      },
      findFirst: async ({ where }: { where: { id: number; businessId: number; branchId: number } }) => {
        seenDetailScopes.push(where);
        const row = rows.find((candidate) =>
          candidate.quote.id === where.id &&
          candidate.businessId === where.businessId &&
          candidate.branchId === where.branchId,
        );
        return row ? { ...detailRow(row.quote.id), clienteId: row.quote.clienteId, vendedorId: row.quote.vendedorId } : null;
      },
    },
    client: {
      findMany: async () => [{ id: 100, nombre: "Cliente" }],
      findFirst: async () => ({ nombre: "Cliente", dni: "1", email: null, telefono: "1", direccion: "Calle" }),
    },
    user: {
      findMany: async () => [{ id: 10, name: "Vendedor Uno" }],
      findFirst: async () => ({ name: "Vendedor Uno" }),
    },
    product: { findMany: async () => [{ id: 200, nombre: "Producto" }] },
  };
  const repository = new QuoteRepository(db as never);

  assert.deepEqual((await repository.findAll(context)).map((quote) => quote.id), [501]);
  assert.deepEqual((await repository.findAll(otherBranch)).map((quote) => quote.id), [502]);
  assert.deepEqual((await repository.findAll(otherBusiness)).map((quote) => quote.id), [503]);
  assert.equal(await repository.findById(context, 502), null);
  assert.equal(await repository.findById(otherBranch, 501), null);
  assert.equal(await repository.findById(otherBusiness, 501), null);
  const ownDetail = await repository.findById(context, 501);
  assert.equal(ownDetail?.id, 501);
  assert.ok(seenListScopes.every((where) => {
    const scope = where as { businessId?: number; branchId?: number };
    return scope.businessId !== undefined && scope.branchId !== undefined;
  }));
  assert.ok(seenDetailScopes.every((where) => {
    const scope = where as { businessId?: number; branchId?: number };
    return scope.businessId !== undefined && scope.branchId !== undefined;
  }));
  assert.equal("businessId" in ownDetail!, false);
  assert.equal("branchId" in ownDetail!, false);
  assert.equal("clienteId" in ownDetail!, false);
  assert.equal("vendedorId" in ownDetail!, false);
  assert.equal("productoId" in ownDetail!.items[0], false);
});

test("[simulada] rechaza cliente ajeno o inactivo antes de guardar", async () => {
  let productRead = false;
  let created = false;
  const tx = {
    client: { findFirst: async () => null },
    product: { findMany: async () => { productRead = true; return []; } },
    quote: { create: async () => { created = true; } },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new QuoteRepository(db as never);

  await assert.rejects(repository.create(context, input), /Cliente no encontrado o inactivo/);
  assert.equal(productRead, false);
  assert.equal(created, false);
});

test("[simulada] rechaza producto de otro negocio o sucursal antes de guardar", async () => {
  let productWhere: unknown;
  let created = false;
  const tx = {
    client: { findFirst: async () => ({ id: input.clienteId }) },
    product: {
      findMany: async ({ where }: { where: unknown }) => {
        productWhere = where;
        return [];
      },
    },
    quote: { create: async () => { created = true; } },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new QuoteRepository(db as never);

  await assert.rejects(repository.create(context, input), /Producto no encontrado/);
  assert.deepEqual(productWhere, {
    id: { in: [input.items[0].productoId] },
    businessId: context.businessId,
    branchId: context.branchId,
    Branch: { businessId: context.businessId },
  });
  assert.equal(created, false);
});

test("[simulada] guarda negocio, sucursal y vendedor exclusivamente desde el contexto", async () => {
  let createData: Record<string, unknown> | undefined;
  const created = detailRow();
  const tx = {
    client: {
      findFirst: async ({ select }: { select: { id?: boolean } }) => select.id
        ? { id: input.clienteId }
        : { nombre: "Cliente", dni: "1", email: null, telefono: "1", direccion: "Calle" },
    },
    user: { findFirst: async () => ({ name: context.userName }) },
    product: {
      findMany: async ({ select }: { select: { nombre?: boolean } }) => select.nombre
        ? [{ id: 200, nombre: "Producto" }]
        : [{ id: 200 }],
    },
    quote: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createData = data;
        return created;
      },
    },
  };
  const db = { $transaction: async (work: (value: typeof tx) => unknown) => work(tx) };
  const repository = new QuoteRepository(db as never);

  const quote = await repository.create(context, input);
  assert.equal(createData?.businessId, context.businessId);
  assert.equal(createData?.branchId, context.branchId);
  assert.equal(createData?.vendedorId, context.userId);
  assert.equal(createData?.total, 0);
  assert.deepEqual(createData?.items, {
    create: [{ productoId: 200, cantidad: 2, precioUnitario: 0, subtotal: 0 }],
  });
  assert.equal(quote.items[0].productoNombre, "Producto");
});
