"use server";

import { purchaseService, productService } from "@/services";
import { requirePermission, Permission } from "@/lib/permissions";
import {
  purchaseCreateSchema,
  type PurchaseCreateInput,
} from "@/lib/validations/purchase.schema";
import { revalidatePath } from "next/cache";
import { requireBranchContext, tenantActionError } from "@/lib/tenant-context";
import { TenantError } from "@/lib/tenant-scope";

function parsePurchaseId(id: string) {
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id)) {
    throw new TenantError("Compra no encontrada");
  }
  return Number(id);
}

export async function createPurchaseAction(data: PurchaseCreateInput) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.COMPRAS_CREAR);

    const parsed = purchaseCreateSchema.parse(data);
    const purchase = await purchaseService.createPurchase(
      parsed,
      context,
    );

    revalidatePath("/dashboard/productos");
    revalidatePath("/dashboard/compras");

    return { success: true, data: purchase };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getProductsForPurchaseAction() {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.COMPRAS_CREAR);

    const products = await productService.getAllProducts(context);
    const data = products.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      codigoBarras: p.codigoBarras,
      imagenUrl: p.imagenUrl,
      stock: p.stock,
    }));

    return { success: true, data };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getAllPurchasesAction() {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.COMPRAS_VER);

    const data = await purchaseService.getAllPurchases(context);

    return { success: true, data };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getPurchaseByIdAction(id: string) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.COMPRAS_VER);

    const purchase = await purchaseService.getPurchaseById(parsePurchaseId(id), context);

    return { success: true, data: purchase };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function cancelPurchaseAction(id: string) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.COMPRAS_ANULAR);

    const purchase = await purchaseService.cancelPurchase(parsePurchaseId(id), context);

    revalidatePath("/dashboard/compras");
    revalidatePath("/dashboard/productos");

    return { success: true, data: purchase };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}
