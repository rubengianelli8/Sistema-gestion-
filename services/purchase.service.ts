import type { PurchaseRepository } from "@/repositories/purchase.repository";
import prisma from "@/lib/prisma";
import type { PurchaseCreateInput } from "@/lib/validations/purchase.schema";
import { productScope, TenantError, type BranchContext } from "@/lib/tenant-scope";

export class PurchaseService {
  constructor(private readonly repository: PurchaseRepository) {}

  async createPurchase(
    data: PurchaseCreateInput,
    context: BranchContext,
  ) {
    const scope = productScope(context);

    return prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findFirst({
        where: { id: data.proveedorId, businessId: context.businessId },
        select: { id: true },
      });
      if (!supplier) {
        throw new TenantError("Proveedor no encontrado");
      }

      const products = await tx.product.findMany({
        where: { id: { in: data.items.map((item) => item.productoId) }, ...scope },
        select: { id: true, nombre: true },
      });
      const byId = new Map(products.map((product) => [product.id, product]));
      const itemsWithSubtotal = data.items.map((item) => {
        const product = byId.get(item.productoId);
        if (!product) throw new TenantError("Producto no encontrado");
        return {
          ...item,
          productoNombre: product.nombre,
          subtotal: item.precioUnitario * item.cantidad,
        };
      });
      const total = itemsWithSubtotal.reduce((sum, item) => sum + item.subtotal, 0);

      const purchase = await this.repository.create(
        {
          proveedorId: data.proveedorId,
          branchId: context.branchId,
          total,
          numeroFactura: data.numeroFactura,
          notas: data.notas,
          items: itemsWithSubtotal,
        },
        tx,
      );

      for (const item of itemsWithSubtotal) {
        await tx.product.update({
          where: { id: item.productoId, ...scope },
          data: { stock: { increment: item.cantidad } },
        });
        await tx.supplierPrice.upsert({
          where: {
            businessId_productoId_proveedorId: {
              businessId: context.businessId,
              productoId: item.productoId,
              proveedorId: data.proveedorId,
            },
          },
          update: { precio: item.precioUnitario },
          create: {
            businessId: context.businessId,
            productoId: item.productoId,
            proveedorId: data.proveedorId,
            precio: item.precioUnitario,
          },
        });
      }

      return purchase;
    });
  }

  async getAllPurchases(context: BranchContext) {
    return this.repository.findAll(context);
  }

  async getPurchaseById(id: number, context: BranchContext) {
    const purchase = await this.repository.findById(id, context);
    if (!purchase) throw new TenantError("Compra no encontrada");
    return purchase;
  }

  async cancelPurchase(id: number, context: BranchContext) {
    return this.repository.cancel(id, context);
  }
}
