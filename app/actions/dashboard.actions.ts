"use server";

import { requireBranchContext } from "@/lib/tenant-context";
import { dashboardService } from "@/services";
import type { DashboardMonthlyStats } from "@/services/dashboard.service";

export async function getDashboardStatsAction(): Promise<{
  success: boolean;
  data?: DashboardMonthlyStats;
  error?: string;
}> {
  try {
    const context = await requireBranchContext();
    const data = await dashboardService.getCurrentMonthStats(context);
    return { success: true, data };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Error desconocido",
    };
  }
}
