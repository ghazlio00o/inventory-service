import {
  Prisma,
  PrismaClient,
  ReservationStatus,
  StockMovementType
} from "../generated/prisma/client";
import { InventoryRepository } from "../repositories/inventory.repository";
import { HttpError } from "../utils/http-error";
import { ReservationInput } from "../validators/inventory.validators";

type Item = { productId: number; quantity: number };
type Result = { success: true };

function combineItems(items: Item[]): Item[] {
  const totals = new Map<number, number>();
  for (const item of items) totals.set(item.productId, (totals.get(item.productId) ?? 0) + item.quantity);
  return [...totals.entries()].map(([productId, quantity]) => ({ productId, quantity })).sort((a, b) => a.productId - b.productId);
}

function itemsKey(items: Item[]) {
  return JSON.stringify(combineItems(items));
}

function hasPostgresSerializationFailure(error: unknown, visited = new Set<object>()): boolean {
  if (!error || typeof error !== "object" || visited.has(error)) return false;
  visited.add(error);

  const candidate = error as Record<string, unknown>;
  if (candidate.code === "40001" || candidate.kind === "TransactionWriteConflict") return true;

  return [candidate.cause, candidate.originalError, candidate.driverAdapterError, candidate.meta]
    .some((nested) => hasPostgresSerializationFailure(nested, visited));
}

function isRetryable(error: unknown) {
  return (error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2034" || error.code === "P2002")) ||
    hasPostgresSerializationFailure(error);
}

export class InventoryService {
  private readonly repository: InventoryRepository;

  constructor(private readonly db: PrismaClient) {
    this.repository = new InventoryRepository(db);
  }

  async getStock(productId: number) {
    const record = await this.repository.getByProductId(productId);
    if (!record) throw new HttpError(404, "INVENTORY_NOT_FOUND", "Inventory entry not found.");
    const availableQuantity = record.quantity - record.reservedQuantity;
    // `stock` is the exact field consumed by the existing React inventory service.
    return {
      productId: record.productId,
      stock: availableQuantity,
      quantity: record.quantity,
      reservedQuantity: record.reservedQuantity,
      availableQuantity
    };
  }

  async checkAvailability(items: Item[]) {
    const combined = combineItems(items);
    const available = await this.repository.getAvailableByProductIds(combined.map((item) => item.productId));
    return combined.every((item) => (available.get(item.productId) ?? -1) >= item.quantity);
  }

  async reserve(input: ReservationInput): Promise<Result> {
    const items = combineItems(input.items);
    const orderId = input.orderId;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.db.$transaction(async (tx) => {
          const previous = await tx.reservation.findUnique({
            where: { orderId },
            include: { items: true }
          });
          if (previous) {
            if (previous.status === ReservationStatus.RESERVED && itemsKey(previous.items) === itemsKey(items)) {
              return { success: true as const };
            }
            throw new HttpError(409, "RESERVATION_CONFLICT", "This order already has a different or released reservation.");
          }

          const rows = await this.repository.lockRows(tx, items.map((item) => item.productId));
          const byId = new Map(rows.map((row) => [row.productId, row]));
          if (rows.length !== items.length) {
            throw new HttpError(404, "PRODUCT_NOT_FOUND", "One or more products have no inventory record.");
          }
          if (items.some((item) => {
            const row = byId.get(item.productId)!;
            return row.quantity - row.reservedQuantity < item.quantity;
          })) {
            throw new HttpError(409, "INSUFFICIENT_STOCK", "Insufficient stock for one or more products.");
          }

          const reservation = await tx.reservation.create({
            data: {
              orderId,
              items: { create: items }
            }
          });
          for (const item of items) {
            await tx.inventory.update({
              where: { productId: item.productId },
              data: { reservedQuantity: { increment: item.quantity } }
            });
            await tx.stockMovement.create({
              data: {
                productId: item.productId,
                reservationId: reservation.id,
                type: StockMovementType.RESERVED,
                quantity: item.quantity
              }
            });
          }
          return { success: true as const };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (!isRetryable(error)) throw error;
      }
    }
    const previous = await this.db.reservation.findUnique({ where: { orderId }, include: { items: true } });
    if (previous?.status === ReservationStatus.RESERVED && itemsKey(previous.items) === itemsKey(items)) return { success: true };
    if (previous) throw new HttpError(409, "RESERVATION_CONFLICT", "This order already has a different or released reservation.");
    throw new HttpError(409, "RESERVATION_RETRY", "Reservation could not be completed due to concurrent updates. Please retry.");
  }

  async release(input: ReservationInput): Promise<Result> {
    const requestedItems = combineItems(input.items);
    const orderId = input.orderId;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.db.$transaction(async (tx) => {
          const reservation = await tx.reservation.findUnique({ where: { orderId }, include: { items: true } });
          if (!reservation) throw new HttpError(404, "RESERVATION_NOT_FOUND", "Reservation not found for this order.");
          const expectedItems = combineItems(reservation.items);
          if (itemsKey(expectedItems) !== itemsKey(requestedItems)) {
            throw new HttpError(409, "RESERVATION_CONFLICT", "Release items do not match the order reservation.");
          }
          if (reservation.status === ReservationStatus.RELEASED) return { success: true as const };

          const rows = await this.repository.lockRows(tx, expectedItems.map((item) => item.productId));
          if (rows.length !== expectedItems.length) {
            throw new HttpError(409, "INVENTORY_INCONSISTENT", "Reserved inventory is missing for this reservation.");
          }
          await tx.reservation.update({
            where: { id: reservation.id },
            data: { status: ReservationStatus.RELEASED }
          });

          for (const item of expectedItems) {
            const changed = await tx.inventory.updateMany({
              where: { productId: item.productId, reservedQuantity: { gte: item.quantity } },
              data: { reservedQuantity: { decrement: item.quantity } }
            });
            if (changed.count !== 1) {
              throw new HttpError(409, "INVENTORY_INCONSISTENT", "Reserved quantity cannot be released safely.");
            }
            await tx.stockMovement.create({
              data: {
                productId: item.productId,
                reservationId: reservation.id,
                type: StockMovementType.RELEASED,
                quantity: item.quantity
              }
            });
          }
          return { success: true as const };
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (!isRetryable(error)) throw error;
      }
    }
    throw new HttpError(409, "RELEASE_RETRY", "Release could not be completed due to concurrent updates. Please retry.");
  }
}
