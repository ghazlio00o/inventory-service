import request from "supertest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { createApp } from "../src/app";
import { PrismaClient } from "../src/generated/prisma/client";
import { InventoryService } from "../src/services/inventory.service";
import { requireTestDatabaseUrl } from "./integration-database";
import { campaignPoolConfig, cleanupCampaignSchema, createCampaignSchema } from "./integration-schema";

const integration = process.env.RUN_DB_INTEGRATION === "true";
const describeIfDb = integration ? describe : describe.skip;
const stock = [
  { productId: 1, quantity: 12 },
  { productId: 2, quantity: 20 },
  { productId: 3, quantity: 8 },
  { productId: 4, quantity: 25 },
  { productId: 5, quantity: 10 },
  { productId: 6, quantity: 15 },
  { productId: 99, quantity: 5 }
];

describeIfDb("Inventory REST integration (PostgreSQL)", () => {
  let admin: Client | undefined;
  let campaign: Awaited<ReturnType<typeof createCampaignSchema>> | undefined;
  let prisma: PrismaClient;
  let service: InventoryService;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    const connectionString = requireTestDatabaseUrl(process.env.INVENTORY_TEST_DATABASE_URL, process.env.NODE_ENV);
    admin = new Client({ connectionString, connectionTimeoutMillis: 5000 });
    try {
      await admin.connect();
    } catch {
      throw new Error("Could not connect to the dedicated Inventory test database.");
    }
    const migration = await readFile(resolve(__dirname, "../prisma/migrations/20261105000000_init/migration.sql"), "utf8");
    campaign = await createCampaignSchema(admin);
    const schema = campaign.name;
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(migration);
    const adapter = new PrismaPg(campaignPoolConfig(connectionString, campaign), { schema });
    prisma = new PrismaClient({ adapter });
    service = new InventoryService(prisma);
    app = createApp(service);
    const paths = await prisma.$queryRaw<{ schema: string }[]>`SELECT current_schema() AS schema`;
    if (paths[0]?.schema !== schema) throw new Error("Prisma is outside the isolated Inventory test schema.");
  });

  beforeEach(async () => {
    await prisma.stockMovement.deleteMany();
    await prisma.reservation.deleteMany();
    for (const record of stock) {
      await prisma.inventory.upsert({
        where: { productId: record.productId },
        create: record,
        update: { quantity: record.quantity, reservedQuantity: 0 }
      });
    }
  });

  afterAll(async () => {
    try {
      await prisma?.$disconnect();
    } finally {
      try {
        if (admin && campaign) await cleanupCampaignSchema(admin, campaign);
      } finally {
        await admin?.end();
      }
    }
  });

  test("returns available stock using the frontend stock property", async () => {
    const response = await request(app).get("/api/inventory/1").expect(200);
    expect(response.body).toMatchObject({ productId: 1, stock: 12, quantity: 12, reservedQuantity: 0, availableQuantity: 12 });
  });

  test("returns 404 for a product without inventory", async () => {
    await request(app).get("/api/inventory/777").expect(404).expect(({ body }) => {
      expect(body).toMatchObject({ code: "INVENTORY_NOT_FOUND", message: expect.any(String) });
    });
  });

  test("checks available and unavailable products, including unknown IDs", async () => {
    await request(app).post("/api/inventory/check").send({ items: [{ productId: 1, quantity: 2 }] }).expect(200, { available: true });
    await request(app).post("/api/inventory/check").send({ items: [{ productId: 1, quantity: 13 }] }).expect(200, { available: false });
    await request(app).post("/api/inventory/check").send({ items: [{ productId: 777, quantity: 1 }] }).expect(200, { available: false });
  });

  test("reserves one and multiple products atomically", async () => {
    await request(app).post("/api/inventory/reserve").send({ orderId: "single", items: [{ productId: 1, quantity: 2 }] }).expect(200, { success: true });
    await request(app).post("/api/inventory/reserve").send({ orderId: "multi", items: [{ productId: 1, quantity: 3 }, { productId: 2, quantity: 4 }] }).expect(200, { success: true });
    expect((await service.getStock(1)).reservedQuantity).toBe(5);
    expect((await service.getStock(2)).reservedQuantity).toBe(4);
    expect(await prisma.reservation.count({ where: { status: "RESERVED" } })).toBe(2);
    expect(await prisma.stockMovement.count({ where: { type: "RESERVED" } })).toBe(3);
  });

  test("rejects insufficient stock without changing any requested product", async () => {
    const response = await request(app).post("/api/inventory/reserve").send({
      orderId: "atomic-failure",
      items: [{ productId: 1, quantity: 2 }, { productId: 2, quantity: 21 }]
    }).expect(409);
    expect(response.body.code).toBe("INSUFFICIENT_STOCK");
    expect((await service.getStock(1)).reservedQuantity).toBe(0);
    expect((await service.getStock(2)).reservedQuantity).toBe(0);
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.stockMovement.count()).toBe(0);
  });

  test("makes duplicate order reservations idempotent and detects mismatched retries", async () => {
    const payload = { orderId: "idempotent-order", items: [{ productId: 1, quantity: 2 }] };
    await request(app).post("/api/inventory/reserve").send(payload).expect(200, { success: true });
    await request(app).post("/api/inventory/reserve").send(payload).expect(200, { success: true });
    expect((await service.getStock(1)).reservedQuantity).toBe(2);
    await request(app).post("/api/inventory/reserve").send({ ...payload, items: [{ productId: 1, quantity: 3 }] }).expect(409);
    expect((await service.getStock(1)).reservedQuantity).toBe(2);
    expect(await prisma.reservation.findMany({ select: { orderId: true, status: true } }))
      .toEqual([{ orderId: payload.orderId, status: "RESERVED" }]);
    expect(await prisma.stockMovement.findMany({ select: { type: true, quantity: true } }))
      .toEqual([{ type: "RESERVED", quantity: 2 }]);
  });

  test("releases a reservation and treats repeated orderId release as a no-op", async () => {
    const payload = { orderId: "release-order", items: [{ productId: 1, quantity: 4 }] };
    await request(app).post("/api/inventory/reserve").send(payload).expect(200);
    await request(app).post("/api/inventory/release").send(payload).expect(200, { success: true });
    expect((await service.getStock(1)).reservedQuantity).toBe(0);
    expect(await prisma.reservation.findUnique({ where: { orderId: payload.orderId } }))
      .toEqual(expect.objectContaining({ status: "RELEASED" }));
    expect(await prisma.stockMovement.findMany({
      where: { type: "RELEASED" }, select: { productId: true, quantity: true }
    })).toEqual([{ productId: 1, quantity: 4 }]);
    await request(app).post("/api/inventory/release").send(payload).expect(200, { success: true });
    expect((await service.getStock(1)).reservedQuantity).toBe(0);
    expect(await prisma.reservation.count({ where: { status: "RELEASED" } })).toBe(1);
    expect(await prisma.stockMovement.count()).toBe(2);
  });

  test("concurrent release replays release stock and movement only once", async () => {
    const payload = { orderId: "concurrent-release-replay", items: [{ productId: 99, quantity: 2 }] };
    await service.reserve(payload);

    const results = await Promise.all([service.release(payload), service.release(payload)]);

    expect(results).toEqual([{ success: true }, { success: true }]);
    expect((await service.getStock(99)).reservedQuantity).toBe(0);
    expect(await prisma.reservation.findUnique({ where: { orderId: payload.orderId } }))
      .toEqual(expect.objectContaining({ status: "RELEASED" }));
    expect(await prisma.stockMovement.count({
      where: { reservation: { orderId: payload.orderId }, type: "RELEASED", quantity: 2 }
    })).toBe(1);
    expect(await prisma.stockMovement.count({ where: { reservation: { orderId: payload.orderId } } })).toBe(2);
  });

  test("releases only the identified order when two orders have identical baskets", async () => {
    const items = [{ productId: 99, quantity: 2 }];
    const first = { orderId: "order-a", items };
    const second = { orderId: "order-b", items };
    await request(app).post("/api/inventory/reserve").send(first).expect(200);
    await request(app).post("/api/inventory/reserve").send(second).expect(200);
    expect((await service.getStock(99)).reservedQuantity).toBe(4);
    expect(await prisma.reservation.count({ where: { status: "RESERVED" } })).toBe(2);
    expect(await prisma.stockMovement.count({ where: { type: "RESERVED" } })).toBe(2);
    await request(app).post("/api/inventory/release").send(first).expect(200);
    await request(app).post("/api/inventory/release").send(first).expect(200);
    await request(app).post("/api/inventory/reserve").send(first).expect(409);
    expect((await service.getStock(99)).reservedQuantity).toBe(2);
    expect(await prisma.reservation.findMany({
      orderBy: { orderId: "asc" }, select: { orderId: true, status: true }
    })).toEqual([
      { orderId: first.orderId, status: "RELEASED" },
      { orderId: second.orderId, status: "RESERVED" }
    ]);
    expect(await prisma.stockMovement.count({ where: { type: "RELEASED" } })).toBe(1);
  });

  test("rejects an unknown ID, mismatched quantities and anonymous writes", async () => {
    const items = [{ productId: 99, quantity: 2 }];
    const payload = { orderId: "known", items };
    await request(app).post("/api/inventory/reserve").send({ items }).expect(400);
    await request(app).post("/api/inventory/reserve").send(payload).expect(200);
    const unknown = await request(app).post("/api/inventory/release")
      .send({ orderId: "unknown", items }).expect(404);
    expect(unknown.body.code).toBe("RESERVATION_NOT_FOUND");
    const mismatch = await request(app).post("/api/inventory/release")
      .send({ ...payload, items: [{ productId: 99, quantity: 3 }] }).expect(409);
    expect(mismatch.body.code).toBe("RESERVATION_CONFLICT");
    await request(app).post("/api/inventory/release").send({ items }).expect(400);
    expect((await service.getStock(99)).reservedQuantity).toBe(2);
    expect(await prisma.reservation.count()).toBe(1);
    expect(await prisma.stockMovement.count({ where: { type: "RELEASED" } })).toBe(0);
  });

  test("leaves a legacy anonymous reservation untouched when a release lacks an order ID", async () => {
    const items = [{ productId: 99, quantity: 2 }];
    const legacy = await prisma.reservation.create({ data: { items: { create: items } } });
    await prisma.inventory.update({ where: { productId: 99 }, data: { reservedQuantity: 2 } });
    await request(app).post("/api/inventory/release").send({ items }).expect(400);
    expect((await service.getStock(99)).reservedQuantity).toBe(2);
    expect(await prisma.reservation.findUnique({ where: { id: legacy.id } }))
      .toEqual(expect.objectContaining({ orderId: null, status: "RESERVED" }));
  });

  test.each(["reserve", "release"] as const)("rolls back %s after the first stock movement", async (operation) => {
    const payload = {
      orderId: "rollback",
      items: [{ productId: 1, quantity: 2 }, { productId: 2, quantity: 3 }]
    };
    const releasing = operation === "release";
    if (releasing) await request(app).post("/api/inventory/reserve").send(payload).expect(200);
    await admin!.query(`
      CREATE FUNCTION fail_second_movement() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.product_id = 2 AND EXISTS (
          SELECT 1 FROM stock_movement
          WHERE product_id = 1 AND reservation_id = NEW.reservation_id AND type = NEW.type
        ) THEN
          RAISE EXCEPTION 'test failure after first movement';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER fail_second_movement BEFORE INSERT ON stock_movement
      FOR EACH ROW EXECUTE FUNCTION fail_second_movement();
    `);
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await request(app).post(`/api/inventory/${operation}`).send(payload).expect(500);
      expect(String(errorLog.mock.calls[0]?.[0])).toContain("test failure after first movement");
    } finally {
      errorLog.mockRestore();
      await admin!.query("DROP TRIGGER fail_second_movement ON stock_movement; DROP FUNCTION fail_second_movement();");
    }
    expect((await service.getStock(1)).reservedQuantity).toBe(releasing ? 2 : 0);
    expect((await service.getStock(2)).reservedQuantity).toBe(releasing ? 3 : 0);
    expect(await prisma.stockMovement.count()).toBe(releasing ? 2 : 0);
    expect(await prisma.reservationItem.count()).toBe(releasing ? 2 : 0);
    expect(await prisma.reservation.findUnique({ where: { orderId: payload.orderId } }))
      .toEqual(releasing ? expect.objectContaining({ status: "RESERVED" }) : null);
  });

  test("allows exactly one of three orders to reserve four of five units concurrently", async () => {
    await prisma.inventory.update({ where: { productId: 99 }, data: { quantity: 5, reservedQuantity: 0 } });
    const attempts = await Promise.allSettled([
      service.reserve({ orderId: "concurrent-a", items: [{ productId: 99, quantity: 4 }] }),
      service.reserve({ orderId: "concurrent-b", items: [{ productId: 99, quantity: 4 }] }),
      service.reserve({ orderId: "concurrent-c", items: [{ productId: 99, quantity: 4 }] })
    ]);
    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((result) => result.status === "rejected")).toHaveLength(2);
    expect((await service.getStock(99)).reservedQuantity).toBe(4);
    expect((await service.getStock(99)).availableQuantity).toBe(1);
    expect(await prisma.reservation.findMany({ select: { status: true } })).toEqual([{ status: "RESERVED" }]);
    expect(await prisma.stockMovement.findMany({ select: { type: true, quantity: true } }))
      .toEqual([{ type: "RESERVED", quantity: 4 }]);
  });

  test("reserves stock once when two concurrent calls replay the same order", async () => {
    const payload = { orderId: "concurrent-replay", items: [{ productId: 99, quantity: 4 }] };
    const results = await Promise.allSettled([service.reserve(payload), service.reserve(payload)]);
    expect((await service.getStock(99)).reservedQuantity).toBe(4);
    expect(await prisma.reservation.findMany({ select: { orderId: true, status: true } }))
      .toEqual([{ orderId: payload.orderId, status: "RESERVED" }]);
    expect(await prisma.stockMovement.findMany({ select: { type: true, quantity: true } }))
      .toEqual([{ type: "RESERVED", quantity: 4 }]);
    // Check the stored state even when one caller receives an unexpected error.
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      expect(result.value).toEqual({ success: true });
    }
  });

  test("three concurrent calls with the same order and basket all succeed idempotently", async () => {
    const payload = { orderId: "concurrent-replay-three", items: [{ productId: 99, quantity: 4 }] };
    const results = await Promise.all([
      service.reserve(payload),
      service.reserve(payload),
      service.reserve(payload)
    ]);
    expect(results).toEqual([{ success: true }, { success: true }, { success: true }]);
    expect((await service.getStock(99)).reservedQuantity).toBe(4);
    expect(await prisma.reservation.count({ where: { orderId: payload.orderId } })).toBe(1);
    expect(await prisma.stockMovement.count({
      where: { reservation: { orderId: payload.orderId }, type: "RESERVED", quantity: 4 }
    })).toBe(1);
  });

  test("concurrent requests cannot bind one order ID to different baskets", async () => {
    const results = await Promise.allSettled([
      service.reserve({ orderId: "concurrent-mismatched-basket", items: [{ productId: 99, quantity: 2 }] }),
      service.reserve({ orderId: "concurrent-mismatched-basket", items: [{ productId: 99, quantity: 3 }] })
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.status).toBe("rejected");
    if (rejected?.status === "rejected") {
      expect(rejected.reason).toMatchObject({ status: 409, code: "RESERVATION_CONFLICT" });
    }
    const reservations = await prisma.reservation.findMany({
      where: { orderId: "concurrent-mismatched-basket" },
      include: { items: true }
    });
    expect(reservations).toHaveLength(1);
    const quantity = reservations[0].items[0].quantity;
    expect([2, 3]).toContain(quantity);
    expect((await service.getStock(99)).reservedQuantity).toBe(quantity);
    expect(await prisma.stockMovement.count({ where: { reservationId: reservations[0].id } })).toBe(1);
  });

  test("retries a persistent native SQLSTATE 40001 exactly four times and rolls back each attempt", async () => {
    await admin!.query(`
      CREATE SEQUENCE retry_attempt_counter;
      CREATE FUNCTION fail_with_serialization_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('retry_attempt_counter');
        RAISE EXCEPTION 'forced serialization conflict' USING ERRCODE = '40001';
      END;
      $$;
      CREATE TRIGGER fail_with_serialization_conflict BEFORE INSERT ON stock_movement
      FOR EACH ROW EXECUTE FUNCTION fail_with_serialization_conflict();
    `);
    try {
      await expect(service.reserve({
        orderId: "persistent-serialization-failure",
        items: [{ productId: 99, quantity: 2 }]
      })).rejects.toMatchObject({ status: 409, code: "RESERVATION_RETRY" });

      const attempts = await admin!.query<{ last_value: string }>(
        "SELECT last_value::text FROM retry_attempt_counter"
      );
      expect(Number(attempts.rows[0]?.last_value)).toBe(4);
      expect((await service.getStock(99)).reservedQuantity).toBe(0);
      expect(await prisma.reservation.count({ where: { orderId: "persistent-serialization-failure" } })).toBe(0);
      expect(await prisma.stockMovement.count()).toBe(0);
    } finally {
      await admin!.query(`
        DROP TRIGGER IF EXISTS fail_with_serialization_conflict ON stock_movement;
        DROP FUNCTION IF EXISTS fail_with_serialization_conflict();
        DROP SEQUENCE IF EXISTS retry_attempt_counter;
      `);
    }
  });

  test("release also retries four native SQLSTATE 40001 conflicts without partial changes", async () => {
    const payload = { orderId: "persistent-release-conflict", items: [{ productId: 99, quantity: 2 }] };
    await service.reserve(payload);
    await admin!.query(`
      CREATE SEQUENCE release_retry_attempt_counter;
      CREATE FUNCTION fail_release_with_serialization_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('release_retry_attempt_counter');
        RAISE EXCEPTION 'forced release serialization conflict' USING ERRCODE = '40001';
      END;
      $$;
      CREATE TRIGGER fail_release_with_serialization_conflict BEFORE INSERT ON stock_movement
      FOR EACH ROW WHEN (NEW.type = 'RELEASED')
      EXECUTE FUNCTION fail_release_with_serialization_conflict();
    `);
    try {
      await expect(service.release(payload)).rejects.toMatchObject({ status: 409, code: "RELEASE_RETRY" });

      const attempts = await admin!.query<{ last_value: string }>(
        "SELECT last_value::text FROM release_retry_attempt_counter"
      );
      expect(Number(attempts.rows[0]?.last_value)).toBe(4);
      expect((await service.getStock(99)).reservedQuantity).toBe(2);
      expect(await prisma.reservation.findUnique({ where: { orderId: payload.orderId } }))
        .toEqual(expect.objectContaining({ status: "RESERVED" }));
      expect(await prisma.stockMovement.count({ where: { reservation: { orderId: payload.orderId } } })).toBe(1);
    } finally {
      await admin!.query(`
        DROP TRIGGER IF EXISTS fail_release_with_serialization_conflict ON stock_movement;
        DROP FUNCTION IF EXISTS fail_release_with_serialization_conflict();
        DROP SEQUENCE IF EXISTS release_retry_attempt_counter;
      `);
    }
  });

  test("validates request shape and preserves JSON client errors", async () => {
    await request(app).post("/api/inventory/check").send({ items: [{ productId: 1, quantity: 0 }] }).expect(400);
    await request(app).post("/api/inventory/check").send({ items: [] }).expect(400);
  });
});
