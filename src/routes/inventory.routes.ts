import { Router } from "express";
import { InventoryController } from "../controllers/inventory.controller";
import { validateBody } from "../middlewares/validate";
import { InventoryService } from "../services/inventory.service";
import { inventoryItemsSchema, reservationSchema } from "../validators/inventory.validators";

export function createInventoryRouter(service: InventoryService) {
  const router = Router();
  const controller = new InventoryController(service);

  router.get("/:productId", controller.getStock);
  router.post("/check", validateBody(inventoryItemsSchema), controller.checkAvailability);
  router.post("/reserve", validateBody(reservationSchema), controller.reserve);
  router.post("/release", validateBody(reservationSchema), controller.release);

  return router;
}
