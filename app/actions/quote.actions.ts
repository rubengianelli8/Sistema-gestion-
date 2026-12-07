"use server";

import { quoteService } from "@/services";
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
