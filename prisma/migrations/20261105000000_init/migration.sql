CREATE TYPE "ReservationStatus" AS ENUM ('RESERVED', 'RELEASED');
CREATE TYPE "StockMovementType" AS ENUM ('RESERVED', 'RELEASED', 'SEED');

CREATE TABLE "inventory" (
    "id" UUID NOT NULL,
    "product_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reserved_quantity" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "inventory_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inventory_product_id_key" UNIQUE ("product_id"),
    CONSTRAINT "inventory_quantity_nonnegative" CHECK ("quantity" >= 0),
    CONSTRAINT "inventory_reserved_nonnegative" CHECK ("reserved_quantity" >= 0),
    CONSTRAINT "inventory_reserved_lte_quantity" CHECK ("reserved_quantity" <= "quantity")
);

CREATE TABLE "reservation" (
    "id" UUID NOT NULL,
    "order_id" TEXT,
    "status" "ReservationStatus" NOT NULL DEFAULT 'RESERVED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "reservation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reservation_order_id_key" UNIQUE ("order_id")
);

CREATE TABLE "reservation_item" (
    "id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "product_id" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    CONSTRAINT "reservation_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "reservation_item_reservation_id_product_id_key" UNIQUE ("reservation_id", "product_id"),
    CONSTRAINT "reservation_item_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "reservation_item_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservation"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "stock_movement" (
    "id" UUID NOT NULL,
    "product_id" INTEGER NOT NULL,
    "reservation_id" UUID,
    "type" "StockMovementType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_movement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_movement_quantity_positive" CHECK ("quantity" > 0),
    CONSTRAINT "stock_movement_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "inventory"("product_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "stock_movement_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservation"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "reservation_status_created_at_idx" ON "reservation"("status", "created_at");
CREATE INDEX "reservation_item_product_id_idx" ON "reservation_item"("product_id");
CREATE INDEX "stock_movement_product_id_created_at_idx" ON "stock_movement"("product_id", "created_at");
CREATE INDEX "stock_movement_reservation_id_idx" ON "stock_movement"("reservation_id");
