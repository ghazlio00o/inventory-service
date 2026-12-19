import { PrismaClient, StockMovementType } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "../src/config/env";

const adapter = new PrismaPg({ connectionString: env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });
const initialStock = [
  { productId: 1, quantity: 12 },
  { productId: 2, quantity: 20 },
  { productId: 3, quantity: 8 },
  { productId: 4, quantity: 25 },
  { productId: 5, quantity: 10 },
  { productId: 6, quantity: 15 }
];

async function main() {
  for (const record of initialStock) {
    const existing = await prisma.inventory.findUnique({ where: { productId: record.productId } });
    if (existing) continue;
    await prisma.$transaction(async (tx) => {
      const created = await tx.inventory.create({ data: record });
      await tx.stockMovement.create({
        data: { productId: created.productId, type: StockMovementType.SEED, quantity: created.quantity }
      });
    });
  }
  console.log(`Seeded ${initialStock.length} frontend product inventory records (existing stock preserved).`);
}

main().catch((error) => {
  console.error("Inventory seed failed.", error);
  process.exitCode = 1;
}).finally(async () => prisma.$disconnect());
