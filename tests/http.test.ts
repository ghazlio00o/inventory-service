import request from "supertest";
import { createApp } from "../src/app";
import { InventoryService } from "../src/services/inventory.service";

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

describe("Inventory HTTP API", () => {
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
