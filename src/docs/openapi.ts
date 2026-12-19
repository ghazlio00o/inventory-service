const itemsRequestProperties = {
  orderId: { type: "string", minLength: 1, maxLength: 200, description: "Stable caller-provided order identifier." },
  items: {
    type: "array",
    minItems: 1,
    maxItems: 100,
    items: {
      type: "object",
      required: ["productId", "quantity"],
      additionalProperties: false,
      properties: {
        productId: { type: "integer", minimum: 1, maximum: 2147483647 },
        quantity: { type: "integer", minimum: 1, maximum: 2147483647 }
      }
    }
  }
} as const;

export const openApiDocument = {
  openapi: "3.0.3",
  info: {
    title: "MSOA Inventory Service",
    version: "1.0.0",
    description: "Stock, availability, reservation, and release API."
  },
  servers: [{ url: "/" }],
  paths: {
    "/api/inventory/{productId}": {
      get: {
        summary: "Get stock for a product",
        parameters: [
          {
            name: "productId",
            in: "path",
            required: true,
            schema: { type: "integer", minimum: 1 }
          }
        ],
        responses: {
          "200": { description: "Stock record, including the frontend-compatible stock field." },
          "400": { description: "Invalid product ID." },
          "404": { description: "Inventory entry not found." }
        }
      }
    },
    "/api/inventory/check": {
      post: {
        summary: "Check availability without reserving stock",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ItemsRequest" }
            }
          }
        },
        responses: {
          "200": { description: "Returns { available: boolean }." },
          "400": { description: "Invalid request." }
        }
      }
    },
    "/api/inventory/reserve": {
      post: {
        summary: "Atomically reserve requested stock",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ReservationRequest" }
            }
          }
        },
        responses: {
          "200": { description: "Returns { success: true }." },
          "400": { description: "Invalid request." },
          "404": { description: "One or more product records do not exist." },
          "409": { description: "Insufficient stock or idempotency conflict." }
        }
      }
    },
    "/api/inventory/release": {
      post: {
        summary: "Release the stock held by the identified order",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ReservationRequest" }
            }
          }
        },
        responses: {
          "200": { description: "Returns { success: true }." },
          "400": { description: "Invalid request." },
          "404": { description: "Reservation not found for this orderId." },
          "409": { description: "Reservation or inventory conflict." }
        }
      }
    }
  },
  components: {
    schemas: {
      ItemsRequest: {
        type: "object",
        required: ["items"],
        additionalProperties: false,
        properties: itemsRequestProperties
      },
      ReservationRequest: {
        type: "object",
        required: ["orderId", "items"],
        additionalProperties: false,
        properties: itemsRequestProperties
      }
    }
  }
} as const;
