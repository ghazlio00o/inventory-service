import { z } from "zod";

export const productIdParamSchema = z.object({
  productId: z.coerce.number().int().positive().max(2147483647)
});

const itemSchema = z.object({
  productId: z.number().int().positive().max(2147483647),
  quantity: z.number().int().positive().max(2147483647)
}).strict();

const itemsSchema = z.array(itemSchema).min(1).max(100).superRefine((items, context) => {
  const totals = new Map<number, number>();
  for (const item of items) {
    const total = (totals.get(item.productId) ?? 0) + item.quantity;
    if (total > 2147483647) {
      context.addIssue({ code: "custom", message: "Combined quantity exceeds the PostgreSQL integer limit.", path: ["items"] });
      return;
    }
    totals.set(item.productId, total);
  }
});

export const inventoryItemsSchema = z.object({
  items: itemsSchema,
  orderId: z.string().trim().min(1).max(200).optional()
}).strict();

export const reservationSchema = inventoryItemsSchema.required({ orderId: true });

export type ReservationInput = z.infer<typeof reservationSchema>;
