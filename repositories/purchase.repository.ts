import prisma from "@/lib/prisma";
import type { Prisma, PrismaClient } from "@prisma/client";
import { PurchaseStatus } from "@prisma/client";

import {
  isTenantId,
  productScope,
  TenantError,
  type BranchContext,
} from "@/lib/tenant-scope";

function purchaseScope(context: BranchContext) {
  const product = productScope(context);
  return {
    branchId: product.branchId,
    Branch: product.Branch,
    proveedor: { businessId: product.businessId },
    items: { every: { producto: product } },
  };
}

const relations = {
  proveedor: true,
  items: { include: { producto: true } },
} as const;

export interface CreatePurchaseItemDto {
  productoId: number;
  productoNombre: string;
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
}

export interface CreatePurchaseDto {
  proveedorId: number;
  branchId: number;
  total: number;
  numeroFactura?: string;
  notas?: string;
  items: CreatePurchaseItemDto[];
}

export class PurchaseRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async create(data: CreatePurchaseDto, tx: Prisma.TransactionClient) {
    return await tx.purchase.create({
      data: {
        proveedorId: data.proveedorId,
        branchId: data.branchId,
        total: data.total,
        estado: PurchaseStatus.RECIBIDA,
        fechaRecepcion: new Date(),
        numeroFactura: data.numeroFactura,
        notas: data.notas,
        items: {
          create: data.items.map((item) => ({
            productoId: item.productoId,
            productoNombre: item.productoNombre,
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
            subtotal: item.subtotal,
          })),
        },
      },
      include: relations,
    });
  }

  async findAll(context: BranchContext) {
    return this.db.purchase.findMany({
      where: purchaseScope(context),
      include: relations,
      orderBy: { fecha: "desc" },
    });
  }

  async findById(id: number, context: BranchContext) {
    if (!isTenantId(id)) throw new TenantError("Compra no encontrada");
    return this.db.purchase.findFirst({
      where: { id, ...purchaseScope(context) },
      include: relations,
    });
  }

  async cancel(id: number, context: BranchContext) {
    if (!isTenantId(id)) throw new TenantError("Compra no encontrada");
    const where = { id, ...purchaseScope(context) };
    const scope = productScope(context);

    return this.db.$transaction(async (tx) => {
      // Solo quien logra la transición puede revertir el ingreso de stock.
      const changed = await tx.purchase.updateMany({
        where: { ...where, estado: PurchaseStatus.RECIBIDA },
        data: { estado: PurchaseStatus.CANCELADA },
      });
      const purchase = await tx.purchase.findFirst({
        where,
        select: {
          estado: true,
          items: {
            select: { productoId: true, productoNombre: true, cantidad: true },
            orderBy: { productoId: "asc" },
          },
        },
      });
      if (!purchase) throw new TenantError("Compra no encontrada");
      if (changed.count !== 1) {
        throw new TenantError(
          purchase.estado === PurchaseStatus.CANCELADA
            ? "La compra ya está anulada"
            : "Solo se pueden anular compras recibidas",
        );
      }

      for (const item of purchase.items) {
        const result = await tx.product.updateMany({
          where: { id: item.productoId, ...scope, stock: { gte: item.cantidad } },
          data: { stock: { decrement: item.cantidad } },
        });
        if (result.count !== 1) {
          throw new TenantError(
            `No se puede anular: stock insuficiente para el producto "${item.productoNombre}"`,
          );
        }
      }
      return tx.purchase.findFirstOrThrow({ where, include: relations });
    });
  }
}
