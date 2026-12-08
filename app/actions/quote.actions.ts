"use server";

import { quoteService } from "@/services";
import { PaymentMethod } from "@prisma/client";
import {
  quoteCreateSchema,
  type QuoteCreateInput,
} from "@/lib/validations/quote.schema";
import { hasPermission, requirePermission, Permission } from "@/lib/permissions";
import { requireBranchContext, tenantActionError } from "@/lib/tenant-context";
import { isTenantId, TenantError } from "@/lib/tenant-scope";

export async function createQuoteAction(data: QuoteCreateInput) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.PRESUPUESTOS_CREAR);

    const validatedData = quoteCreateSchema.parse(data);

    const quote = await quoteService.createQuote(context, validatedData);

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
    const canConvert = hasPermission(context.rol, Permission.PRESUPUESTOS_CONVERTIR) &&
      hasPermission(context.rol, Permission.VENTAS_CREAR);
    return { success: true, data: quotes, canConvert };
  } catch (error) {
    return {
      success: false,
      error: tenantActionError(error),
    };
  }
}

export async function convertQuoteToSaleAction(id: number, paymentMethod: PaymentMethod) {
  try {
    const context = await requireBranchContext();
    requirePermission(context.rol, Permission.PRESUPUESTOS_VER);
    requirePermission(context.rol, Permission.PRESUPUESTOS_CONVERTIR);
    requirePermission(context.rol, Permission.VENTAS_CREAR);

    if (!isTenantId(id)) throw new TenantError("Presupuesto inválido");
    if (!Object.values(PaymentMethod).includes(paymentMethod)) {
      throw new TenantError("Elegí un medio de pago válido");
    }

    const sale = await quoteService.convertToSale(context, id, paymentMethod);
    return { success: true, saleId: sale.id } as const;
  } catch (error) {
    return { success: false, error: tenantActionError(error) } as const;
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
