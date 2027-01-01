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
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      res.status(503).json({ status: "unavailable", service: "inventory" });
      return;
    }
    res.status(200).json({ status: "ready", service: "inventory" });
  });
  const readPort = env.INVENTORY_DASHBOARD_PORT;
  if (readPort !== undefined) {
    if (readPort === env.PORT) throw new Error("Dashboard and writer ports must differ.");
    const readHost = env.INVENTORY_DOCKER === "1" ? "dashboard" : "127.0.0.1";
    app.get("/api/dashboard/inventory", async (req, res) => {
      res.set("Cache-Control", "no-store");
      const timeout = AbortSignal.timeout(8000);
      const queryStart = req.originalUrl.indexOf("?");
      const query = queryStart < 0 ? "" : req.originalUrl.slice(queryStart);
      try {
        const upstream = await fetch(`http://${readHost}:${readPort}/api/dashboard/inventory${query}`, {
          headers: req.headers.authorization ? { Authorization: req.headers.authorization } : {},
          redirect: "error",
          signal: timeout
        });
        const data = await upstream.json();
        res.status(upstream.status).json(data);
      } catch {
        res.status(timeout.aborted ? 504 : 503).json({ error: "projection unavailable" });
      }
    });
  }

  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(openApiDocument));
  app.use("/api/inventory", createInventoryRouter(service));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
