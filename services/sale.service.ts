import type { SaleCreateInput } from "@/lib/validations/sale.schema";
import type { BranchContext } from "@/lib/tenant-context";
import { SaleRepository } from "@/repositories/sale.repository";

export class SaleService {
  constructor(private readonly repository: SaleRepository) {}

  async createSale(context: BranchContext, data: SaleCreateInput) {
    return this.repository.create(context, data);
  }

  async getAllSales(context: BranchContext) {
    return this.repository.findAll(context);
  }

  async getSaleById(context: BranchContext, id: number) {
    const sale = await this.repository.findById(context, id);
    if (!sale) throw new Error("Venta no encontrada");
    return sale;
  }

  async cancelSale(context: BranchContext, id: number) {
    return this.repository.cancel(context, id);
  }
}
