import request from "supertest";
import { createApp } from "../src/app";
import { InventoryService } from "../src/services/inventory.service";

import { prisma } from "../src/config/database";

jest.mock("../src/config/database", () => ({ prisma: { $queryRaw: jest.fn() } }));

import { env } from "../src/config/env";

const fakeService = {
  getStock: jest.fn(),
  checkAvailability: jest.fn(),
  reserve: jest.fn(),
  release: jest.fn()
};
const app = createApp(fakeService as unknown as InventoryService);

beforeEach(() => {
  jest.clearAllMocks();
  fakeService.getStock.mockResolvedValue({
    productId: 1,
    stock: 9,
    quantity: 12,
    reservedQuantity: 3,
    availableQuantity: 9
  });
  fakeService.checkAvailability.mockResolvedValue(true);
  fakeService.reserve.mockResolvedValue({ success: true });
  fakeService.release.mockResolvedValue({ success: true });
});

describe("Optional dashboard forwarding", () => {
  const path = "/api/dashboard/inventory";
  const original = env.INVENTORY_DASHBOARD_PORT;
  const originalDocker = env.INVENTORY_DOCKER;
  afterEach(() => {
    env.INVENTORY_DASHBOARD_PORT = original;
    env.INVENTORY_DOCKER = originalDocker;
    jest.restoreAllMocks();
  });

  test("does not expose a route without a configured read port", async () => {
    env.INVENTORY_DASHBOARD_PORT = undefined;
    await request(createApp()).get(path).expect(404);
  });

  test("rejects a loop to the writer", () => {
    env.INVENTORY_DASHBOARD_PORT = env.PORT;
    expect(() => createApp()).toThrow("ports must differ");
  });

  test("forwards only authorization to the loopback read API and preserves its status", async () => {
    env.INVENTORY_DASHBOARD_PORT = 58114;
    const get = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ error: "unauthorized" }, { status: 401 }));
    await request(createApp()).get(path).set("Authorization", "Bearer invalid").set("Cookie", "ignored")
      .expect("Cache-Control", "no-store").expect(401, { error: "unauthorized" });
    expect(get).toHaveBeenCalledWith("http://127.0.0.1:58114" + path, expect.objectContaining({
      headers: { Authorization: "Bearer invalid" }, redirect: "error"
    }));
  });

  test("uses the Compose read service when container mode is enabled", async () => {
    env.INVENTORY_DOCKER = "1";
    env.INVENTORY_DASHBOARD_PORT = 58114;
    const get = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ products: [] }));
    await request(createApp()).get(path).expect(200, { products: [] });
    expect(get).toHaveBeenCalledWith("http://dashboard:58114" + path, expect.any(Object));
  });

  test("keeps connection errors private", async () => {
    env.INVENTORY_DASHBOARD_PORT = 58114;
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("private detail"));
    await request(createApp()).get(path).expect(503, { error: "projection unavailable" });
  });
});

describe("Inventory HTTP API", () => {
  test("readiness follows database recovery while liveness stays independent", async () => {
    const query = jest.mocked(prisma.$queryRaw);
    query.mockResolvedValueOnce([1]).mockRejectedValueOnce(new Error("private detail")).mockResolvedValueOnce([1]);
    const ready = { status: "ready", service: "inventory" };
    await request(app).get("/health/ready").expect(200, ready);
    await request(app).get("/health/ready").expect(503, { status: "unavailable", service: "inventory" });
    await request(app).get("/health").expect(200, { status: "ok", service: "inventory" });
    expect(query).toHaveBeenCalledTimes(2);
    await request(app).get("/health/ready").expect(200, ready);
  });

  test("serves liveness without opening a database connection", async () => {
    await request(app).get("/health").expect(200, { status: "ok", service: "inventory" });
  });

  test("returns frontend-compatible stock and permits the configured frontend origin", async () => {
    const response = await request(app)
      .get("/api/inventory/1")
      .set("Origin", "http://localhost:5173")
      .expect(200);
    expect(response.body.stock).toBe(9);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
  });

  test("returns 400 for an invalid product path", async () => {
    await request(app).get("/api/inventory/not-a-number").expect(400);
  });

  test("rejects product IDs outside PostgreSQL integer range before querying stock", async () => {
    const response = await request(app).get("/api/inventory/2147483648").expect(400);
    expect(response.body.code).toBe("VALIDATION_ERROR");
    expect(fakeService.getStock).not.toHaveBeenCalled();
  });

  test("returns the available boolean expected by the frontend", async () => {
    fakeService.checkAvailability.mockResolvedValue(false);
    await request(app)
      .post("/api/inventory/check")
      .send({ items: [{ productId: 1, quantity: 10 }] })
      .expect(200, { available: false });
  });

  test.each(["reserve", "release"] as const)("passes the identified %s payload to the service", async (operation) => {
    const payload = { orderId: "order-a", items: [{ productId: 1, quantity: 2 }] };
    await request(app)
      .post("/api/inventory/" + operation)
      .send(payload)
      .expect(200, { success: true });
    expect(fakeService[operation]).toHaveBeenCalledWith(payload);
  });

  test.each(["reserve", "release"] as const)("rejects an anonymous %s before invoking the service", async (operation) => {
    await request(app)
      .post("/api/inventory/" + operation)
      .send({ items: [{ productId: 1, quantity: 2 }] })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe("VALIDATION_ERROR"));
    expect(fakeService[operation]).not.toHaveBeenCalled();
  });

  test("returns a structured 400 for invalid body shape", async () => {
    const response = await request(app)
      .post("/api/inventory/check")
      .send({ items: [{ productId: 1, quantity: 0 }] })
      .expect(400);
    expect(response.body).toMatchObject({ code: "VALIDATION_ERROR", message: "Invalid request body." });
  });

  test("returns a structured 400 for malformed JSON", async () => {
    await request(app)
      .post("/api/inventory/check")
      .set("Content-Type", "application/json")
      .send('{"items":')
      .expect(400, { code: "INVALID_JSON", message: "Request body must contain valid JSON." });
  });

  test("returns 404 for unknown routes", async () => {
    await request(app).get("/unknown").expect(404, { code: "ROUTE_NOT_FOUND", message: "Route not found." });
  });

  test("does not expose unexpected error details", async () => {
    const errorLog = jest.spyOn(console, "error").mockImplementation(() => undefined);
    fakeService.getStock.mockRejectedValue(new Error("database password in internal details"));
    const response = await request(app).get("/api/inventory/1").expect(500);
    expect(response.body).toEqual({ code: "INTERNAL_ERROR", message: "An unexpected error occurred." });
    errorLog.mockRestore();
  });
});
