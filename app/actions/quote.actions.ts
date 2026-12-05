"use server";

import { quoteService, productService } from "@/services";
import {
  quoteCreateSchema,
  type QuoteCreateInput,
} from "@/lib/validations/quote.schema";
import { requirePermission, Permission } from "@/lib/permissions";
import { requireBranchContext, tenantActionError } from "@/lib/tenant-context";

export async function createQuoteAction(data: QuoteCreateInput) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.PRESUPUESTOS_CREAR);

    const validatedData = quoteCreateSchema.parse(data);

    // Obtener información de productos y calcular totales
    const items = await Promise.all(
      validatedData.items.map(async (item) => {
        const product = await productService.getProductById(context, item.productoId);

        if (!product) {
          throw new Error(`Producto con ID ${item.productoId} no encontrado`);
        }

        const precioUnitario = 0;
        const subtotal = precioUnitario * item.cantidad;

        return {
          productoId: item.productoId,
          productoNombre: product.nombre,
          cantidad: item.cantidad,
          precioUnitario,
          subtotal,
        };
      }),
    );

    const total = items.reduce((sum, item) => sum + item.subtotal, 0);

    const quoteData = {
      clienteId: validatedData.clienteId,
      total,
      validezDias: validatedData.validezDias,
      notas: validatedData.notas,
      items,
    };

    const quote = await quoteService.createQuote(context, quoteData);

    return {
      success: true,
      data: quote,
      message: "Presupuesto creado exitosamente",
    };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getAllQuotesAction() {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.PRESUPUESTOS_VER);

    const quotes = await quoteService.getAllQuotes(context);
    return { success: true, data: quotes };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function getQuoteByIdAction(id: string) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.PRESUPUESTOS_VER);

    const quote = await quoteService.getQuoteById(context, parseInt(id, 10));
    return { success: true, data: quote };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}
