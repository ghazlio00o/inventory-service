# Inventory integration contract

## Existing collective Gateway

The official [Gateway](https://github.com/BOULATARM/API-Gateway-and-Service-Discovery) at `34c800dc9d7969ca78d78d7794c3c864c0cf5688` has been tested locally. Keep its existing instance and image. Use one worker for the in-memory registry. Restrict registry writes to trusted operators. Verify GET /registry/services before registering and after each restart. Stop on a conflicting address. POST /registry/register with application/json when absent.

```json
{"name":"inventory-service","address":"http://inventory-service:8083"}
```

The Gateway removes /inventory from incoming paths. For example, POST /inventory/api/inventory/reserve reaches POST /api/inventory/reserve. Probe GET /inventory/health/ready. A missing registry entry or a transport failure can yield 503. The local gateway profile includes a helper that checks every five seconds and leaves conflicts untouched.

## Compose handoff

First agree on PostgreSQL and Kafka ownership with the platform team. Reuse an existing Inventory deployment if present. Run the example only with approval for a dedicated database server and broker, an unused project name, a trusted external network with unique DNS aliases and no other Inventory instance. Keep COMPOSE_PROFILES unset. Save this overlay outside the repository as ../inventory.edge.yaml. It joins the existing Gateway network and suppresses host bindings (Compose 5.8.1).

```yaml
services:
  inventory-service:
    ports: !reset []
  grpc:
    ports: !reset []
networks:
  edge:
    external: true
    name: ${TEAM_NETWORK:?Set TEAM_NETWORK to the existing network}
```

```powershell
$env:TEAM_NETWORK = '<existing-network>'
docker network inspect $env:TEAM_NETWORK --format '{{.Name}}'
docker compose -p inventory-team -f compose.inventory.yaml -f ../inventory.edge.yaml config --services
docker compose -p inventory-team -f compose.inventory.yaml -f ../inventory.edge.yaml up -d --build --wait --wait-timeout 180
```

Verify the service list excludes gateway and registration before starting. Register manually as above. If PostgreSQL or Kafka is shared, defer startup until the team supplies isolated databases, roles, topic, ACLs and connectivity. The bundled bootstrap assumes fresh dedicated resources at db and kafka. Never run it on shared infrastructure. Inventory owns its tables and projections.

| Component | Build, settings and readiness |
| --- | --- |
| inventory-service | Repository root Dockerfile target writer. PORT=8083, INVENTORY_DOCKER=1, INVENTORY_DASHBOARD_PORT=58114. GET /health for liveness and /health/ready for database readiness. |
| grpc | Target python, grpc:50051 on edge. Requires a healthy writer. Probe channel readiness. |
| db and kafka | Internal backend only. PostgreSQL 17.12 on 5432 and Kafka 4.4.0 on 9092. Check pg_isready and topic listing. |
| keys and bootstrap | Targets python and bootstrap. Keys generates the owner password before db. Bootstrap waits for both stores, applies migrations, creates the read model and topic, and provisions roles. Both jobs must succeed. |
| publisher, consumer and dashboard | Reuse the Python image built by keys. INVENTORY_DOCKER=1, LAB8_DB_PORT=5432, LAB8_KAFKA_PORT=9092. Probe dashboard:58114 and check projection progress. |

Keep history, events and owner volumes with writer_cfg, publisher_cfg, consumer_cfg and read_cfg. The owner password stays private to provisioning and PostgreSQL. Each application reads its own /run/role/config with database credentials. The writer uses DATABASE_URL, the publisher uses PUBLISH_PASSWORD and the consumer and API use READ_CONFIG. The consumer uses READ_GROUP=dashboard_history_v1. The read API also needs READ_TOKEN. Distribute the bearer privately to authorized callers. Default optional loopback bindings are REST_HOST_PORT=8083, GRPC_HOST_PORT=50051 and GATEWAY_HOST_PORT=8080 with the local Gateway profile.

## Orders and Catalog

Live calls from Orders and identifier mapping with Catalog remain unverified. Agree on a stable positive integer productId shared with Catalog and provision stock separately. Inventory has no public product creation, confirmation or deletion route. Orders owns durable orchestration, compensation and reconciliation.

Use JSON with 1–100 lines. productId, quantity and each combined quantity must be integers from 1 to 2147483647. Duplicate product lines are summed and sorted by ID. Use a stable opaque orderId of 1–200 characters after trimming. Extra fields are rejected.

```json
{"orderId":"order-42","items":[{"productId":17,"quantity":2}]}
```

| Direct REST path | Successful response |
| --- | --- |
| GET /api/inventory/17 | `{"productId":17,"quantity":10,"reservedQuantity":2,"availableQuantity":8,"stock":8}` |
| POST /api/inventory/check | `{"available":true}` or false. orderId is optional. Advisory only. |
| POST /api/inventory/reserve | `{"success":true}` for a new or matching active hold. |
| POST /api/inventory/release | `{"success":true}` for a matching hold, including a released one. |

Retry ambiguous results with the same ID and normalized basket. Matching replays return 200 without extra movements. Inventory errors include code and message. Correct invalid input (400), reconcile missing products or reservations (404) and handle insufficient stock, changed baskets or reopening a released hold (409). Retry RESERVATION_RETRY and RELEASE_RETRY with bounded backoff. Investigate INVENTORY_INCONSISTENT. Never authorize purchases using a stale projection.

The plaintext [gRPC contract](docs/order_inventory.proto) implements only inventory.order.v1.OrderInventory/CheckAvailability with repeated items (int32 product_id and quantity) and a boolean available response. Use REST for mutations. Other RPCs remain proposals.

## Dashboard and events

GET /api/dashboard/inventory accepts one Authorization bearer value, no query parameters. The Gateway forwards caller credentials. The independent read API validates the token. Missing or invalid credentials return 401. Invalid parameters return 400. Read database failure returns 503. Dashboard relay connection failure and timeout return 503 and 504. A successful response contains totalProducts, totalQuantity, reservedQuantity, availableQuantity, outOfStockProducts, lowStockProducts, lowStockThreshold, lastUpdatedAt and products with productId, quantity, reservedQuantity and availableQuantity. Available equals quantity minus reserved. Count zero separately from positive values at or below the threshold (default 10). Empty totals are zero and the last timestamp is null. This is the latest active snapshot time, not a lag gauge.

The Inventory-owned inventory.events.v1.history topic uses UTF-8 decimal product keys and JSON schemaVersion 1. Each event has eventId (UUID), eventType (inventory.stock.created, inventory.stock.reserved or inventory.stock.released), aggregateId (product ID), aggregateVersion (per-product integer), occurredAt (UTC), source (inventory-service), payload (the stock fields above), and correlationId when payload.orderId exists. The local topic has three partitions. Use committed reads. Ignore matching duplicates, reject conflicting IDs, and apply strictly newer full snapshots. Version zero represents pre-publication stock. Delivery is at least once. Maintain fixed partitions. No general update or delete events are produced. Use approved service interfaces for team aggregation. Do not authorize orders from stale projections. Token distribution, cross-service authentication and the central UI remain team responsibilities.
