import { createApp } from "./app";
import { env } from "./config/env";
import { prisma } from "./config/database";

const server = createApp().listen(env.PORT, env.INVENTORY_DOCKER === "1" ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`Inventory Service listening on http://localhost:${env.PORT}`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received; shutting down Inventory Service.`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
