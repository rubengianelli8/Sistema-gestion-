import {
  productScope,
  saleScope,
  TenantError,
  type BranchContext,
} from "@/lib/tenant-scope";
import type { SaleCreateInput } from "@/lib/validations/sale.schema";
import type { Prisma, PrismaClient } from "@prisma/client";
import { SaleStatus } from "@prisma/client";

type RequestedItem = SaleCreateInput["items"][number];

function aggregateItems(items: RequestedItem[]) {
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

const saleSelect = {
  id: true,
  clienteId: true,
  vendedorId: true,
  total: true,
  estado: true,
  metodoPago: true,
  notas: true,
  fecha: true,
  createdAt: true,
  branchId: true,
  items: {
    select: {
      id: true,
      saleId: true,
      productoId: true,
      cantidad: true,
      precioUnitario: true,
      porcentajeDescuento: true,
      porcentajeGanancia: true,
      ganancia_neta: true,
      taxId: true,
      subtotal: true,
    },
  },
} as const;

export async function decrementSaleStock(
  tx: Prisma.TransactionClient,
  context: BranchContext,
  items: RequestedItem[],
  productsById: ReadonlyMap<number, { nombre: string }>,
) {
  for (const item of items) {
    const result = await tx.product.updateMany({
      where: {
        id: item.productoId,
        ...productScope(context),
        stock: { gte: item.cantidad },
      },
      data: { stock: { decrement: item.cantidad } },
    });
    if (result.count !== 1) {
      throw new TenantError(`Stock insuficiente para ${productsById.get(item.productoId)!.nombre}`);
    }
  }
}

export class SaleRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(context: BranchContext, data: SaleCreateInput) {
    const requestedItems = aggregateItems(data.items);
    const productIds = requestedItems.map((item) => item.productoId);

    return this.db.$transaction(async (tx) => {
      let client: { id: number; nombre: string } | null = null;
      if (data.clienteId !== undefined) {
        client = await tx.client.findFirst({
          where: {
            id: data.clienteId,
            businessId: context.businessId,
            activo: true,
          },
          select: { id: true, nombre: true },
        });
        if (!client) throw new TenantError("Cliente no encontrado o inactivo");
      }

      const products = await tx.product.findMany({
        where: { id: { in: productIds }, ...productScope(context) },
        select: {
          id: true,
          nombre: true,
          precio: true,
          stock: true,
          branchId: true,
          businessId: true,
        },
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

      await decrementSaleStock(tx, context, items, productsById);

      const sale = await tx.sale.create({
        data: {
          clienteId: client?.id,
          vendedorId: context.userId,
          total: items.reduce((sum, item) => sum + item.subtotal, 0),
          metodoPago: data.metodoPago,
          notas: data.notas,
          branchId: context.branchId,
          items: {
            create: items.map((item) => ({
              ...item,
              porcentajeGanancia: 0,
              ganancia_neta: 0,
              porcentajeDescuento: 0,
            })),
          },
        },
        select: saleSelect,
      });

      return {
        ...sale,
        cliente: client,
        vendedor: { name: context.userName },
        items: sale.items.map((item) => ({
          ...item,
          producto: productsById.get(item.productoId) ?? null,
        })),
      };
    });
  }

  async findAll(context: BranchContext) {
    const sales = await this.db.sale.findMany({
      where: saleScope(context),
      select: saleSelect,
      orderBy: { fecha: "desc" },
    });
    return this.attachScopedRelations(context, sales);
  }

  async findById(context: BranchContext, id: number) {
    const sale = await this.db.sale.findFirst({
      where: { id, ...saleScope(context) },
      select: saleSelect,
    });
    if (!sale) return null;
    const [result] = await this.attachScopedRelations(context, [sale]);
    return result;
  }

  async cancel(context: BranchContext, id: number) {
    return this.db.$transaction(async (tx) => {
      const sale = await tx.sale.findFirst({
        where: { id, ...saleScope(context) },
        select: saleSelect,
      });
      if (!sale) throw new TenantError("Venta no encontrada");

      const claimed = await tx.sale.updateMany({
        where: {
          id,
          ...saleScope(context),
          estado: { not: SaleStatus.ANULADA },
        },
        data: { estado: SaleStatus.ANULADA },
      });
      if (claimed.count !== 1) throw new TenantError("La venta ya está anulada");

      const quantities = aggregateItems(
        sale.items.map((item) => ({
          productoId: item.productoId,
          cantidad: item.cantidad,
        })),
      );
      for (const item of quantities) {
        const restored = await tx.product.updateMany({
          where: { id: item.productoId, ...productScope(context) },
          data: { stock: { increment: item.cantidad } },
        });
        if (restored.count !== 1) {
          throw new TenantError("No se pudo reponer el stock de la venta");
        }
      }

      const [result] = await this.attachScopedRelations(
        context,
        [{ ...sale, estado: SaleStatus.ANULADA }],
        tx,
      );
      return result;
    });
  }

  private async attachScopedRelations<T extends {
    clienteId: number | null;
    vendedorId: number;
    items: { productoId: number }[];
  }>(context: BranchContext, sales: T[], db: Prisma.TransactionClient = this.db) {
    if (sales.length === 0) return [];
    const clientIds = [...new Set(sales.flatMap((sale) => sale.clienteId ?? []))];
    const sellerIds = [...new Set(sales.map((sale) => sale.vendedorId))];
    const productIds = [
      ...new Set(sales.flatMap((sale) => sale.items.map((item) => item.productoId))),
    ];

    const [clients, sellers, products] = await Promise.all([
      db.client.findMany({
        where: { id: { in: clientIds }, businessId: context.businessId },
        select: { id: true, nombre: true },
      }),
      db.user.findMany({
        where: { id: { in: sellerIds }, businessId: context.businessId },
        select: { id: true, name: true },
      }),
      db.product.findMany({
        where: { id: { in: productIds }, ...productScope(context) },
        select: {
          id: true,
          nombre: true,
          imagenUrl: true,
          codigoBarras: true,
          precio: true,
          stock: true,
          branchId: true,
          businessId: true,
        },
      }),
    ]);

    const clientsById = new Map(clients.map((client) => [client.id, client]));
    const sellersById = new Map(sellers.map((seller) => [seller.id, seller]));
    const productsById = new Map(products.map((product) => [product.id, product]));

    return sales.map((sale) => {
      const cliente = sale.clienteId === null ? null : clientsById.get(sale.clienteId) ?? null;
      const vendedor = sellersById.get(sale.vendedorId) ?? null;
      return {
        ...sale,
        clienteId: cliente?.id ?? null,
        cliente,
        vendedorId: vendedor?.id ?? null,
        vendedor,
        items: sale.items.map((item) => {
          const producto = productsById.get(item.productoId) ?? null;
          return { ...item, productoId: producto?.id ?? null, producto };
        }),
      };
    });
  }
}
