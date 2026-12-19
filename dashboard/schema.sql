CREATE TABLE inventory_projection (
 product_id int PRIMARY KEY CHECK(product_id>0),
 quantity int NOT NULL CHECK(quantity>=0),
 reserved_quantity int NOT NULL CHECK(reserved_quantity BETWEEN 0 AND quantity),
 available_quantity int GENERATED ALWAYS AS (quantity-reserved_quantity) STORED,
 aggregate_version int NOT NULL CHECK(aggregate_version>=0),
 is_deleted boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL
);
CREATE TABLE processed_events (
 event_id uuid PRIMARY KEY,
 aggregate_id int NOT NULL,
 aggregate_version int NOT NULL,
 fingerprint bytea NOT NULL,
 processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(aggregate_id, aggregate_version)
);
