import "server-only";

import type { Session } from "next-auth";
import { auth } from "@/app/api/auth/[...nextauth]/route";
import prisma from "@/lib/prisma";
import {
  isTenantId as isId,
  TenantError,
  type BranchContext,
  type BusinessContext,
} from "@/lib/tenant-scope";
export {
  assertBusinessContext,
  productScope,
  saleScope,
  TenantError,
  type BranchContext,
  type BusinessContext,
} from "@/lib/tenant-scope";

async function loadBusinessContext(session: Session | null): Promise<BusinessContext> {
  const identity = session?.user;
  const userId = Number(identity?.id);
  if (!identity || !/^[1-9]\d*$/.test(identity.id) || !isId(userId) || !isId(identity.businessId)) {
    throw new TenantError("No autorizado");
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, estado: true, businessId: true, rol: true, business: { select: { id: true } } },
  });
  if (!user || !user.estado || !isId(user.businessId) || user.businessId !== identity.businessId || user.business?.id !== identity.businessId) {
    throw new TenantError("No autorizado");
  }
  return Object.freeze({ userId: user.id, userName: user.name, businessId: user.businessId, rol: user.rol });
}

export async function requireBusinessContext(): Promise<BusinessContext> {
  return loadBusinessContext(await auth());
}

export async function requireBranchContext(): Promise<BranchContext> {
  const session = await auth();
  const context = await loadBusinessContext(session);
  const branchId = session?.user.branchId;
  if (!isId(branchId)) throw new TenantError("No autorizado");
  const branch = await prisma.branch.findFirst({
    where: { id: branchId, businessId: context.businessId },
    select: { id: true },
  });
  if (!branch) throw new TenantError("No autorizado");
  return Object.freeze({ ...context, branchId: branch.id });
}

export function tenantActionError(error: unknown): string {
  if (error instanceof TenantError) return error.message;
  // Do not expose database details or information about records outside the current context.
  return "No se pudo completar la operación. Revisá los datos ingresados.";
}
