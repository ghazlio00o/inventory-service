import { inventoryItemsSchema } from "../src/validators/inventory.validators";

describe("Inventory request validation", () => {
  test("accepts numeric product IDs used by the frontend", () => {
    expect(inventoryItemsSchema.safeParse({ items: [{ productId: 1, quantity: 2 }] }).success).toBe(true);
  });

  test("accepts an optional orderId extension", () => {
    expect(inventoryItemsSchema.safeParse({ orderId: "order-1", items: [{ productId: 1, quantity: 2 }] }).success).toBe(true);
  });

  test.each([
    { items: [] },
    { items: [{ productId: "1", quantity: 1 }] },
    { items: [{ productId: 1, quantity: 0 }] },
    { items: [{ productId: 0, quantity: 1 }] },
    { items: [{ productId: 1, quantity: 2147483648 }] },
    { items: [{ productId: 1, quantity: 2000000000 }, { productId: 1, quantity: 2000000000 }] }
  ])("rejects invalid payload %#", (payload) => {
    expect(inventoryItemsSchema.safeParse(payload).success).toBe(false);
  });
});
