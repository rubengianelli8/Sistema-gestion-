import assert from "node:assert/strict";
import test from "node:test";
import { PurchaseStatus, UserRole, type PrismaClient } from "@prisma/client";
import type { BranchContext } from "@/lib/tenant-scope";
import { PurchaseRepository } from "@/repositories/purchase.repository";
import { PurchaseService } from "@/services/purchase.service";

const context: BranchContext = {
  userId: 1,
  userName: "Compras",
  rol: UserRole.ADMIN,
  businessId: 1,
  branchId: 11,
};

const scope = {
  branchId: 11,
  Branch: { businessId: 1 },
  proveedor: { businessId: 1 },
  items: { every: { producto: { businessId: 1, branchId: 11, Branch: { businessId: 1 } } } },
};

type PurchaseFilter = typeof scope & { id?: number; estado?: PurchaseStatus };
type ProductFilter = (typeof scope.items.every.producto) & { id: number; stock: { gte: number } };

function fixture(secondProductStock = 8) {
  const products = [
    { id: 101, businessId: 1, branchId: 11, stock: 10 },
    { id: 102, businessId: 1, branchId: 11, stock: secondProductStock },
    { id: 103, businessId: 1, branchId: 12, stock: 10 },
  ];
  const branchBusinesses = new Map([[11, 1], [12, 1], [21, 2]]);
  const items = [
    { productoId: 101, productoNombre: "Arena", cantidad: 3 },
    { productoId: 102, productoNombre: "Piedra", cantidad: 4 },
  ];
  const purchases = [
    { id: 1, branchId: 11, supplierBusinessId: 1, items },
    { id: 2, branchId: 12, supplierBusinessId: 1, items: [] },
    { id: 3, branchId: 21, supplierBusinessId: 2, items: [] },
    { id: 4, branchId: 11, supplierBusinessId: 2, items },
    { id: 5, branchId: 11, supplierBusinessId: 1, items: [{ ...items[0], productoId: 103 }] },
  ].map((purchase) => ({ ...purchase, estado: PurchaseStatus.RECIBIDA as PurchaseStatus }));

  let state = { products, purchases };
  const stockWrites: number[] = [];

  function delegates(rows: typeof state) {
    function find({ id, estado, ...filters }: PurchaseFilter) {
      assert.deepEqual(filters, scope);
      return rows.purchases.filter((purchase) =>
        (id === undefined || purchase.id === id) &&
        (estado === undefined || purchase.estado === estado) &&
        purchase.branchId === filters.branchId &&
        branchBusinesses.get(purchase.branchId) === filters.Branch.businessId &&
        purchase.supplierBusinessId === filters.proveedor.businessId &&
        purchase.items.every((item) => rows.products.some((product) => {
          const productFilter = filters.items.every.producto;
          return product.id === item.productoId && product.branchId === productFilter.branchId &&
            product.businessId === productFilter.businessId &&
            branchBusinesses.get(product.branchId) === productFilter.Branch.businessId;
        })),
      );
    }

    return {
      purchase: {
        findMany: async ({ where }: { where: PurchaseFilter }) => find(where),
        findFirst: async ({ where }: { where: PurchaseFilter }) => find(where)[0] ?? null,
        findFirstOrThrow: async ({ where }: { where: PurchaseFilter }) => {
          const purchase = find(where)[0];
          assert.ok(purchase);
          return purchase;
        },
        updateMany: async ({ where, data }: { where: PurchaseFilter; data: { estado: PurchaseStatus } }) => {
          assert.equal(where.estado, PurchaseStatus.RECIBIDA);
          const matches = find(where);
          for (const purchase of matches) purchase.estado = data.estado;
          return { count: matches.length };
        },
      },
      product: {
        updateMany: async ({ where, data }: { where: ProductFilter; data: { stock: { decrement: number } } }) => {
          const { id, stock, ...filters } = where;
          assert.deepEqual(filters, scope.items.every.producto);
          assert.equal(stock.gte, data.stock.decrement);
          const product = rows.products.find((row) => row.id === id && row.stock >= stock.gte);
          if (!product) return { count: 0 };
          product.stock -= data.stock.decrement;
          stockWrites.push(product.id);
          return { count: 1 };
        },
      },
    };
  }

  const db = {
    purchase: {
      findMany: ({ where }: { where: PurchaseFilter }) => delegates(state).purchase.findMany({ where }),
      findFirst: ({ where }: { where: PurchaseFilter }) => delegates(state).purchase.findFirst({ where }),
    },
    $transaction: async <T>(run: (tx: ReturnType<typeof delegates>) => Promise<T>) => {
      const draft = structuredClone(state);
      const result = await run(delegates(draft));
      state = draft;
      return result;
    },
  };

  return {
    service: new PurchaseService(new PurchaseRepository(db as unknown as PrismaClient)),
    snapshot: () => structuredClone(state),
    stockWrites,
  };
}

test("listado y detalle limitan las compras al negocio y la sucursal", async () => {
  const { service } = fixture();
  assert.deepEqual((await service.getAllPurchases(context)).map(({ id }) => id), [1]);
  assert.equal((await service.getPurchaseById(1, context)).id, 1);
  for (const id of [2, 3, 4, 5, 999]) {
    await assert.rejects(() => service.getPurchaseById(id, context), { message: "Compra no encontrada" });
  }
});

test("anular una compra ajena o con relaciones cruzadas no escribe stock", async () => {
  const { service, snapshot, stockWrites } = fixture();
  const before = snapshot();
  for (const id of [2, 3, 4, 5, 999]) {
    await assert.rejects(() => service.cancelPurchase(id, context), { message: "Compra no encontrada" });
  }
  assert.deepEqual(stockWrites, []);
  assert.deepEqual(snapshot(), before);
});

test("la anulación descuenta stock una sola vez", async () => {
  const { service, snapshot, stockWrites } = fixture();
  const cancelled = await service.cancelPurchase(1, context);
  assert.equal(cancelled.estado, PurchaseStatus.CANCELADA);
  assert.deepEqual(snapshot().products.map(({ stock }) => stock), [7, 4, 10]);
  const after = snapshot();
  await assert.rejects(() => service.cancelPurchase(1, context), { message: "La compra ya está anulada" });
  assert.deepEqual(stockWrites, [101, 102]);
  assert.deepEqual(snapshot(), after);
});

test("si el segundo producto no tiene stock, se revierten el estado y todos los descuentos", async () => {
  const { service, snapshot, stockWrites } = fixture(2);
  const before = snapshot();
  await assert.rejects(() => service.cancelPurchase(1, context), {
    message: 'No se puede anular: stock insuficiente para el producto "Piedra"',
  });
  assert.deepEqual(stockWrites, [101]);
  assert.equal((await service.getPurchaseById(1, context)).estado, PurchaseStatus.RECIBIDA);
  assert.deepEqual(snapshot(), before);
});
