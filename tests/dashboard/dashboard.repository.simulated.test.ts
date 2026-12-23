import assert from "node:assert/strict";
import test from "node:test";
import { SaleStatus, UserRole } from "@prisma/client";
import type { BranchContext } from "@/lib/tenant-scope";
import { DashboardRepository } from "@/repositories/dashboard.repository";
import { DashboardService } from "@/services/dashboard.service";

const businessOneBranchOne: BranchContext = Object.freeze({
  userId: 10,
  userName: "Vendedor Uno",
  businessId: 1,
  branchId: 11,
  rol: UserRole.VENDEDOR,
});
const businessOneBranchTwo = Object.freeze({
  ...businessOneBranchOne,
  branchId: 12,
});
const businessTwoBranch = Object.freeze({
  ...businessOneBranchOne,
  businessId: 2,
  branchId: 21,
});

const reference = new Date(2026, 11, 15, 12);
const inMonth = new Date(2026, 11, 4, 12);

test("[simulada] el Dashboard aísla ventas por sucursal y clientes por negocio", async () => {
  const sales = [
    { businessId: 1, branchId: 11, fecha: inMonth, total: 10, estado: SaleStatus.COMPLETADA },
    { businessId: 1, branchId: 11, fecha: inMonth, total: 999, estado: SaleStatus.ANULADA },
    { businessId: 1, branchId: 12, fecha: inMonth, total: 20, estado: SaleStatus.COMPLETADA },
    { businessId: 2, branchId: 21, fecha: inMonth, total: 30, estado: SaleStatus.COMPLETADA },
  ];
  const clients = [
    { businessId: 1, createdAt: inMonth },
    { businessId: 1, createdAt: new Date(2026, 11, 8, 12) },
    { businessId: 2, createdAt: inMonth },
  ];
  const salesScopes: unknown[] = [];
  const clientScopes: unknown[] = [];
  const db = {
    sale: {
      findMany: async ({ where }: {
        where: {
          branchId: number;
          Branch: { businessId: number };
          fecha: { gte: Date; lt: Date };
          estado: { not: SaleStatus };
        };
      }) => {
        salesScopes.push(where);
        return sales.filter((sale) =>
          sale.businessId === where.Branch.businessId &&
          sale.branchId === where.branchId &&
          sale.fecha >= where.fecha.gte &&
          sale.fecha < where.fecha.lt &&
          sale.estado !== where.estado.not,
        ).map(({ fecha, total }) => ({ fecha, total }));
      },
    },
    client: {
      findMany: async ({ where }: {
        where: { businessId: number; createdAt: { gte: Date; lt: Date } };
      }) => {
        clientScopes.push(where);
        return clients.filter((client) =>
          client.businessId === where.businessId &&
          client.createdAt >= where.createdAt.gte &&
          client.createdAt < where.createdAt.lt,
        ).map(({ createdAt }) => ({ createdAt }));
      },
    },
  };
  const service = new DashboardService(new DashboardRepository(db as never));

  const branchOne = await service.getCurrentMonthStats(businessOneBranchOne, reference);
  const branchTwo = await service.getCurrentMonthStats(businessOneBranchTwo, reference);
  const otherBusiness = await service.getCurrentMonthStats(businessTwoBranch, reference);

  assert.deepEqual(
    [branchOne.salesCount.total, branchOne.salesAmount.total, branchOne.newCustomers.total],
    [1, 10, 2],
  );
  assert.deepEqual(
    [branchTwo.salesCount.total, branchTwo.salesAmount.total, branchTwo.newCustomers.total],
    [1, 20, 2],
  );
  assert.deepEqual(
    [otherBusiness.salesCount.total, otherBusiness.salesAmount.total, otherBusiness.newCustomers.total],
    [1, 30, 1],
  );
  assert.ok(salesScopes.every((scope) => {
    const where = scope as { branchId?: number; Branch?: { businessId?: number } };
    return where.branchId !== undefined && where.Branch?.businessId !== undefined;
  }));
  assert.ok(clientScopes.every((scope) => {
    const where = scope as { businessId?: number; branchId?: number };
    return where.businessId !== undefined && where.branchId === undefined;
  }));
});
