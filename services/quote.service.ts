import type { BranchContext } from "@/lib/tenant-context";
import type { PaymentMethod } from "@prisma/client";
import {
  QuoteRepository,
  type CreateQuoteDto,
} from "@/repositories/quote.repository";

export class QuoteService {
  constructor(private readonly repository: QuoteRepository) {}

  async createQuote(context: BranchContext, data: CreateQuoteDto) {
    return this.repository.create(context, data);
  }

  async getAllQuotes(context: BranchContext) {
    return this.repository.findAll(context);
  }

  async convertToSale(context: BranchContext, id: number, paymentMethod: PaymentMethod) {
    return this.repository.convertToSale(context, id, paymentMethod);
  }

  async getQuoteById(context: BranchContext, id: number) {
    const quote = await this.repository.findById(context, id);
    if (!quote) throw new Error("Presupuesto no encontrado");
    return quote;
  }
}
