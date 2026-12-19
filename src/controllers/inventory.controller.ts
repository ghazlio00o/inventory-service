import { Request, Response } from "express";
import { InventoryService } from "../services/inventory.service";
import { HttpError } from "../utils/http-error";
import { inventoryItemsSchema, productIdParamSchema, reservationSchema } from "../validators/inventory.validators";

export class InventoryController {
  constructor(private readonly service: InventoryService) {}

  getStock = async (req: Request, res: Response) => {
    const parsed = productIdParamSchema.safeParse({ productId: req.params.productId });
    if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", "productId must be a positive integer.");
    res.status(200).json(await this.service.getStock(parsed.data.productId));
  };

  checkAvailability = async (req: Request, res: Response) => {
    const input = inventoryItemsSchema.parse(req.body);
    res.status(200).json({ available: await this.service.checkAvailability(input.items) });
  };

  reserve = async (req: Request, res: Response) => {
    const input = reservationSchema.parse(req.body);
    res.status(200).json(await this.service.reserve(input));
  };

  release = async (req: Request, res: Response) => {
    const input = reservationSchema.parse(req.body);
    res.status(200).json(await this.service.release(input));
  };
}
