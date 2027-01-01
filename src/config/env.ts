import dotenv from "dotenv";
import { z } from "zod";

dotenv.config();

const envSchema = z.object({
  INVENTORY_DOCKER: z.literal("1").optional(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8083),
  DATABASE_URL: z.string().url().or(z.string().startsWith("postgresql://")),
  INVENTORY_DASHBOARD_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  FRONTEND_ORIGIN: z.string().default("http://localhost:5173")
});

export const env = envSchema.parse(process.env);
