import { PrismaClient } from "../src/generated/prisma/client";
import { InventoryService } from "../src/services/inventory.service";

describe("InventoryService transaction retries", () => {
  test("retries a Prisma PostgreSQL serialization conflict and returns the idempotent result", async () => {
    const transaction = jest.fn()
      .mockRejectedValueOnce({ cause: { kind: "TransactionWriteConflict" } })
      .mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => callback({
        reservation: {
          findUnique: jest.fn().mockResolvedValue({
            status: "RESERVED",
            items: [{ productId: 1, quantity: 2 }]
          })
        }
      }));
    const service = new InventoryService({ $transaction: transaction } as unknown as PrismaClient);

    await expect(service.reserve({ orderId: "retry-order", items: [{ productId: 1, quantity: 2 }] }))
      .resolves.toEqual({ success: true });
    expect(transaction).toHaveBeenCalledTimes(2);
  });
});
