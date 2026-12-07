import prisma from "@/lib/prisma";
import {
  productScope,
  TenantError,
  type BranchContext,
} from "@/lib/tenant-scope";
import type { Prisma, PrismaClient } from "@prisma/client";

export interface CreateQuoteDto {
  clienteId: number;
  validezDias: number;
  notas?: string;
  items: {
    productoId: number;
    cantidad: number;
  }[];
}

function aggregateItems(items: CreateQuoteDto["items"]) {
  const quantities = new Map<number, number>();
  for (const item of items) {
    quantities.set(
      item.productoId,
      (quantities.get(item.productoId) ?? 0) + item.cantidad,
    );
  }
  return [...quantities.entries()]
    .map(([productoId, cantidad]) => ({ productoId, cantidad }))
    .sort((a, b) => a.productoId - b.productoId);
}

const quoteListSelect = {
  id: true,
  clienteId: true,
  vendedorId: true,
  total: true,
  estado: true,
  fecha: true,
} as const;

const quoteDetailSelect = {
  ...quoteListSelect,
  validezDias: true,
  notas: true,
  items: {
    select: {
      productoId: true,
      cantidad: true,
      precioUnitario: true,
      subtotal: true,
    },
  },
} as const;

type QuoteListRow = Prisma.QuoteGetPayload<{ select: typeof quoteListSelect }>;
type QuoteDetailRow = Prisma.QuoteGetPayload<{ select: typeof quoteDetailSelect }>;

function quoteScope(context: BranchContext) {
  return {
    businessId: context.businessId,
    branchId: context.branchId,
    branch: { businessId: context.businessId },
  };
}

export class QuoteRepository {
  constructor(private readonly db: PrismaClient = prisma) {}

  async create(context: BranchContext, data: CreateQuoteDto) {
    const requestedItems = aggregateItems(data.items);
    const productIds = requestedItems.map((item) => item.productoId);

    return this.db.$transaction(async (tx) => {
      const client = await tx.client.findFirst({
        where: {
          id: data.clienteId,
          businessId: context.businessId,
          activo: true,
        },
        select: { id: true },
      });
      if (!client) throw new TenantError("Cliente no encontrado o inactivo");

      const products = await tx.product.findMany({
        where: { id: { in: productIds }, ...productScope(context) },
        select: { id: true, precio: true },
      });
      if (products.length !== productIds.length) {
        throw new TenantError("Producto no encontrado");
      }

      const productsById = new Map(products.map((product) => [product.id, product]));
      const items = requestedItems.map((item) => {
        const product = productsById.get(item.productoId)!;
        return {
          productoId: product.id,
          cantidad: item.cantidad,
          precioUnitario: product.precio,
          subtotal: product.precio * item.cantidad,
        };
      });

      const quote = await tx.quote.create({
        data: {
          businessId: context.businessId,
          branchId: context.branchId,
          clienteId: client.id,
          vendedorId: context.userId,
          total: items.reduce((sum, item) => sum + item.subtotal, 0),
          validezDias: data.validezDias,
          notas: data.notas,
          items: {
            create: items,
          },
        },
        select: quoteDetailSelect,
      });

      return this.attachDetail(context, quote, tx);
    });
  }

  async findAll(context: BranchContext) {
    const quotes = await this.db.quote.findMany({
      where: quoteScope(context),
      select: quoteListSelect,
      orderBy: { fecha: "desc" },
    });
    return this.attachList(context, quotes);
  }

  async findById(context: BranchContext, id: number) {
    const quote = await this.db.quote.findFirst({
      where: { id, ...quoteScope(context) },
      select: quoteDetailSelect,
    });
    if (!quote) return null;
    return this.attachDetail(context, quote);
  }

  private async attachList(
    context: BranchContext,
    quotes: QuoteListRow[],
    db: Prisma.TransactionClient | PrismaClient = this.db,
  ) {
    if (quotes.length === 0) return [];
    const clientIds = [...new Set(quotes.map((quote) => quote.clienteId))];
    const sellerIds = [...new Set(quotes.map((quote) => quote.vendedorId))];
    const [clients, sellers] = await Promise.all([
      db.client.findMany({
        where: { id: { in: clientIds }, businessId: context.businessId },
        select: { id: true, nombre: true },
      }),
      db.user.findMany({
        where: { id: { in: sellerIds }, businessId: context.businessId },
        select: { id: true, name: true },
      }),
    ]);
    const clientsById = new Map(clients.map((client) => [client.id, client]));
    const sellersById = new Map(sellers.map((seller) => [seller.id, seller]));

    return quotes.map(({ clienteId, vendedorId, ...quote }) => ({
      ...quote,
      cliente: clientsById.get(clienteId)
        ? { nombre: clientsById.get(clienteId)!.nombre }
        : null,
      vendedorNombre: sellersById.get(vendedorId)?.name ?? null,
    }));
  }

  private async attachDetail(
    context: BranchContext,
    quote: QuoteDetailRow,
    db: Prisma.TransactionClient | PrismaClient = this.db,
  ) {
    const productIds = [...new Set(quote.items.map((item) => item.productoId))];
    const [client, seller, products] = await Promise.all([
      db.client.findFirst({
        where: { id: quote.clienteId, businessId: context.businessId },
        select: {
          nombre: true,
          dni: true,
          email: true,
          telefono: true,
          direccion: true,
        },
      }),
      db.user.findFirst({
        where: { id: quote.vendedorId, businessId: context.businessId },
        select: { name: true },
      }),
      db.product.findMany({
        where: { id: { in: productIds }, ...productScope(context) },
        select: { id: true, nombre: true },
      }),
    ]);
    if (!client) throw new TenantError("Presupuesto no encontrado");
    const productsById = new Map(products.map((product) => [product.id, product]));

    return {
      id: quote.id,
      total: quote.total,
      estado: quote.estado,
      fecha: quote.fecha,
      validezDias: quote.validezDias,
      notas: quote.notas,
      cliente: client,
      vendedorNombre: seller?.name ?? null,
      items: quote.items.map(({ productoId, ...item }) => ({
        ...item,
        productoNombre: productsById.get(productoId)?.nombre ?? null,
      })),
    };
  }
}
