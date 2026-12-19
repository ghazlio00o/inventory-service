import express from "express";
import cors from "cors";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { prisma } from "./config/database";
import { errorHandler, notFoundHandler } from "./middlewares/error-handler";
import { createInventoryRouter } from "./routes/inventory.routes";
import { InventoryService } from "./services/inventory.service";
import { openApiDocument } from "./docs/openapi";

export function createApp(service = new InventoryService(prisma)) {
  const app = express();
  const origins = env.FRONTEND_ORIGIN.split(",").map((origin) => origin.trim()).filter(Boolean);

  app.disable("x-powered-by");
  app.use(cors({ origin: (origin, callback) => {
    if (!origin || origins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin is not allowed by CORS."));
  }, methods: ["GET", "POST", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization"] }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", (_req, res) => res.status(200).json({ status: "ok", service: "inventory" }));
  app.get("/health/ready", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: "ready", service: "inventory" });
  });
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
  app.use("/api/inventory", createInventoryRouter(service));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
