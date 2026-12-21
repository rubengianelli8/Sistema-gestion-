import prisma from "@/lib/prisma";
import { decrementSaleStock } from "@/repositories/sale.repository";
import {
  productScope,
  TenantError,
  type BranchContext,
} from "@/lib/tenant-scope";
import { QuoteStatus, type PaymentMethod, type Prisma, type PrismaClient } from "@prisma/client";

const convertibleStatuses = [QuoteStatus.PENDIENTE, QuoteStatus.APROBADO];
const dayInMilliseconds = 24 * 60 * 60 * 1000;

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
  convertidoAVentaId: true,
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

  async convertToSale(context: BranchContext, id: number, metodoPago: PaymentMethod) {
    const where = { id, ...quoteScope(context) };
    return this.db.$transaction(async (tx) => {
      const quote = await tx.quote.findFirst({ where, select: quoteDetailSelect });
      if (!quote) throw new TenantError("Presupuesto no encontrado");
      if (quote.convertidoAVentaId !== null || quote.estado === QuoteStatus.CONVERTIDO) {
        throw new TenantError("El presupuesto ya fue convertido en venta");
      }
      if (quote.estado === QuoteStatus.RECHAZADO) {
        throw new TenantError("El presupuesto está rechazado");
      }

      const earliestValidDate = new Date(Date.now() - quote.validezDias * dayInMilliseconds);
      if (quote.fecha <= earliestValidDate) throw new TenantError("El presupuesto está vencido");
      if (quote.items.length === 0 || quote.items.some(({ cantidad }) => cantidad <= 0)) {
        throw new TenantError("El presupuesto no tiene cantidades válidas para vender");
      }

      const claimed = await tx.quote.updateMany({
        where: {
          ...where,
          estado: { in: convertibleStatuses },
          convertidoAVentaId: null,
          validezDias: quote.validezDias,
          fecha: { gt: earliestValidDate },
        },
        data: { estado: QuoteStatus.CONVERTIDO },
      });
      if (claimed.count !== 1) {
        throw new TenantError("El presupuesto ya fue convertido o cambió de estado. Actualizá el listado.");
      }

      const client = await tx.client.findFirst({
        where: { id: quote.clienteId, businessId: context.businessId, activo: true },
        select: { id: true },
      });
      if (!client) throw new TenantError("Cliente no encontrado o inactivo");

      const quantities = aggregateItems(quote.items);
      const products = await tx.product.findMany({
        where: { id: { in: quantities.map(({ productoId }) => productoId) }, ...productScope(context) },
        select: { id: true, nombre: true },
      });
      if (products.length !== quantities.length) throw new TenantError("Producto no encontrado en la sucursal");
      await decrementSaleStock(tx, context, quantities, new Map(products.map((product) => [product.id, product])));

      const sale = await tx.sale.create({
        data: {
          clienteId: client.id,
          vendedorId: context.userId,
          branchId: context.branchId,
          metodoPago,
          notas: quote.notas,
          total: quote.total,
          items: {
            create: quote.items.map((item) => ({
              ...item,
              porcentajeGanancia: 0,
              ganancia_neta: 0,
              porcentajeDescuento: 0,
            })),
          },
        },
        select: { id: true },
      });

      await tx.quote.update({ where, data: { convertidoAVentaId: sale.id }, select: { id: true } });
      return sale;
    });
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
