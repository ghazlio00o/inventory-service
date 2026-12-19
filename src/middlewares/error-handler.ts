import { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import { env } from "../config/env";
import { HttpError } from "../utils/http-error";

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ code: "ROUTE_NOT_FOUND", message: "Route not found." });
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ code: error.code, message: error.message });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ code: "VALIDATION_ERROR", message: "Invalid request.", details: error.flatten() });
    return;
  }

  const candidate = error as { status?: number; code?: string; message?: string; details?: unknown };
  if (candidate.status === 400 && candidate.code === "VALIDATION_ERROR") {
    res.status(400).json({
      code: candidate.code,
      message: candidate.message ?? "Invalid request.",
      ...(candidate.details && env.NODE_ENV !== "production" ? { details: candidate.details } : {})
    });
    return;
  }

  if (candidate.status === 400 && (candidate as { type?: string }).type === "entity.parse.failed") {
    res.status(400).json({ code: "INVALID_JSON", message: "Request body must contain valid JSON." });
    return;
  }

  if (candidate.message === "Origin is not allowed by CORS.") {
    res.status(403).json({ code: "CORS_ORIGIN_DENIED", message: "Request origin is not allowed." });
    return;
  }

  if (env.NODE_ENV !== "production") console.error(error);
  res.status(500).json({ code: "INTERNAL_ERROR", message: "An unexpected error occurred." });
};
