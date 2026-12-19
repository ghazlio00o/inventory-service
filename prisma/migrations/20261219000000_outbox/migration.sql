BEGIN;
CREATE TABLE inventory_outbox (
 event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 aggregate_id integer NOT NULL,
 aggregate_version integer NOT NULL CHECK (aggregate_version > 0),
 event_type text NOT NULL,
 schema_version integer NOT NULL DEFAULT 1,
 payload jsonb NOT NULL,
 occurred_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 published_at timestamptz(3),
 attempts integer NOT NULL DEFAULT 0,
 UNIQUE (aggregate_id, aggregate_version)
);
CREATE INDEX inventory_pending ON inventory_outbox(occurred_at,event_id) WHERE published_at IS NULL;
CREATE INDEX inventory_head ON inventory_outbox(aggregate_id,aggregate_version) WHERE published_at IS NULL;

-- Inventory inserts and the service's preceding UPDATE own the product lock.
-- Keep the latest version for every product permanently.
CREATE FUNCTION emit_stock_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 stock inventory%ROWTYPE;
 kind text := 'created';
 details jsonb := '{}';
BEGIN
 IF TG_TABLE_NAME = 'inventory' THEN
   stock := NEW;
 ELSE
   SELECT * INTO STRICT stock FROM inventory WHERE product_id=NEW.product_id FOR UPDATE;
   SELECT jsonb_build_object('orderId',order_id) INTO STRICT details
     FROM reservation WHERE id=NEW.reservation_id;
   kind := lower(NEW.type::text);
 END IF;
 INSERT INTO inventory_outbox(aggregate_id,aggregate_version,event_type,payload)
 SELECT stock.product_id,coalesce(max(aggregate_version),0)+1,'inventory.stock.'||kind,
   details || jsonb_build_object('productId',stock.product_id,'quantity',stock.quantity,
     'reservedQuantity',stock.reserved_quantity,'availableQuantity',stock.quantity-stock.reserved_quantity)
 FROM inventory_outbox WHERE aggregate_id=stock.product_id;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_created AFTER INSERT ON inventory FOR EACH ROW EXECUTE FUNCTION emit_stock_event();
CREATE TRIGGER stock_changed AFTER INSERT ON stock_movement FOR EACH ROW
 WHEN (NEW.type IN ('RESERVED','RELEASED')) EXECUTE FUNCTION emit_stock_event();
COMMIT;
