import type { UserRole } from "@prisma/client";

export interface BusinessContext {
  readonly userId: number;
  readonly userName: string;
  readonly businessId: number;
  readonly rol: UserRole;
}

export interface BranchContext extends BusinessContext {
  readonly branchId: number;
}

export class TenantError extends Error {}

export function isTenantId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function assertBusinessContext(context: BusinessContext): void {
  if (!context || !isTenantId(context.businessId) || !isTenantId(context.userId)) {
    throw new TenantError("No autorizado");
  }
}

export function productScope(context: BranchContext) {
  assertBusinessContext(context);
  if (!isTenantId(context.branchId)) throw new TenantError("No autorizado");
  return {
    businessId: context.businessId,
    branchId: context.branchId,
    Branch: { businessId: context.businessId },
  };
}

export function saleScope(context: BranchContext) {
  assertBusinessContext(context);
  if (!isTenantId(context.branchId)) throw new TenantError("No autorizado");
  return { branchId: context.branchId, Branch: { businessId: context.businessId } };
}
