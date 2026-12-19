import { NextFunction, Request, Response } from "express";
import { ZodSchema } from "zod";

export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next({
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Invalid request body.",
        details: parsed.error.flatten()
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}
