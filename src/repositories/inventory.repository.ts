import { Prisma, PrismaClient } from "../generated/prisma/client";

export type InventoryRow = {
  productId: number;
  quantity: number;
  reservedQuantity: number;
};

export class InventoryRepository {
  constructor(private readonly db: PrismaClient) {}

  getByProductId(productId: number) {
    return this.db.inventory.findUnique({ where: { productId } });
  }

  async getAvailableByProductIds(productIds: number[]) {
    const rows = await this.db.inventory.findMany({
      where: { productId: { in: productIds } },
      select: { productId: true, quantity: true, reservedQuantity: true }
    });
    return new Map(rows.map((row) => [row.productId, row.quantity - row.reservedQuantity]));
  }

  lockRows(tx: Prisma.TransactionClient, productIds: number[]) {
    return tx.$queryRaw<InventoryRow[]>(Prisma.sql`
      SELECT "product_id" AS "productId", "quantity", "reserved_quantity" AS "reservedQuantity"
      FROM "inventory"
      WHERE "product_id" IN (${Prisma.join(productIds)})
      ORDER BY "product_id"
      FOR UPDATE
    `);
  }
}
