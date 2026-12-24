import prisma from "@/lib/prisma";
import type { BranchContext } from "@/lib/tenant-scope";
import { SaleStatus, type PrismaClient } from "@prisma/client";

export class DashboardRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async getSalesInMonth(context: BranchContext, start: Date, end: Date) {
    return await this.db.sale.findMany({
      where: {
        branchId: context.branchId,
        Branch: { businessId: context.businessId },
        fecha: { gte: start, lt: end },
        estado: { not: SaleStatus.ANULADA },
      },
      select: { fecha: true, total: true },
    });
  }

  async getNewClientsInMonth(context: BranchContext, start: Date, end: Date) {
    return await this.db.client.findMany({
      where: {
        businessId: context.businessId,
        createdAt: { gte: start, lt: end },
      },
      select: { createdAt: true },
    });
  }
}
