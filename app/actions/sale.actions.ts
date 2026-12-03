"use server";

import { revalidatePath } from "next/cache";
import { saleService, productService } from "@/services";
import {
  saleCreateSchema,
  type SaleCreateInput,
} from "@/lib/validations/sale.schema";
import { requirePermission, Permission } from "@/lib/permissions";
import { requireBranchContext, tenantActionError } from "@/lib/tenant-context";

export type SaleProductDto = {
  id: number;
  nombre: string;
  imagenUrl: string | null;
  codigoBarras: string | null;
  precio: number;
  stockActual: number;
};

function toSaleProductDto(product: {
  id: number;
  nombre: string;
  imagenUrl: string | null;
  codigoBarras: string | null;
  precio: number;
  stock: number;
}): SaleProductDto {
  return {
    id: product.id,
    nombre: product.nombre,
    imagenUrl: product.imagenUrl,
    codigoBarras: product.codigoBarras,
    precio: product.precio ?? 0,
    stockActual: product.stock,
  };
}

export async function createSaleAction(data: SaleCreateInput) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.VENTAS_CREAR);

    const validatedData = saleCreateSchema.parse(data);

    const sale = await saleService.createSale(context, validatedData);

    return { success: true, data: sale, message: "Venta creada exitosamente" };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getAllSalesAction() {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.VENTAS_VER);

    const sales = await saleService.getAllSales(context);
    return { success: true, data: sales };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function cancelSaleAction(id: number) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.VENTAS_ANULAR);

    const sale = await saleService.cancelSale(context, id);
    revalidatePath("/dashboard/ventas");
    revalidatePath("/dashboard/productos");

    return { success: true, data: sale };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function searchProductsForSaleAction(query: string) {
  try {
    const context = await requireBranchContext();

    requirePermission(context.rol, Permission.VENTAS_CREAR);

    const q = query.trim();
    if (q.length < 2) {
      return { success: true, data: [] as SaleProductDto[] };
    }

    const products = await productService.searchProductsForSale(context, q);
    return {
      success: true,
      data: products.map(toSaleProductDto),
    };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function lookupProductByBarcodeForSaleAction(barcode: string) {
  try {
    const context = await requireBranchContext();

    requirePermission(context.rol, Permission.VENTAS_CREAR);

    const code = barcode.trim();
    if (!code) {
      return { success: false, error: "Código de barras vacío" };
    }

    const product = await productService.getProductByBarcode(context, code);
    if (!product) {
      return {
        success: false,
        error: `No se encontró un producto con código ${code}`,
      };
    }

    return { success: true, data: toSaleProductDto(product) };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}
