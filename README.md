# Inventory Service

Inventory owns on-hand quantities, reservations and movement history. Express and Prisma execute commands in PostgreSQL. A Python gRPC adapter delegates availability checks to REST. Two database triggers write stock snapshots into a transactional outbox. A Python publisher delivers them to Kafka. A separate consumer updates a PostgreSQL read database for the Inventory dashboard.

## Choose one installation path

Use **A** for the complete lab. Use **B** for an existing standalone REST environment. Never run the standalone migrations before the fresh dashboard installer. It requires an empty database.

### A. Fresh Inventory and dashboard stack

Use a fresh Windows host with PowerShell 7, Node 24, npm 11.6.2, Python 3.11 and Docker Compose in Linux container mode. The package pins PostgreSQL 17.12 and Kafka 4.4.0. Reserve loopback ports 58432, 59092, 8083, 50051 and 58114. These are the defaults. Use fresh volumes for each installation.

For a second stack set these variables before Compose and setup. Choose an unused suffix of 6 to 24 lowercase letters or digits after inventorylab_. Verify the project and its volumes are new. Use distinct free decimal ports from 1 to 65535.

~~~powershell
$env:COMPOSE_PROJECT_NAME = 'inventorylab_sample01'
$env:LAB8_DB_PORT = '58462'
$env:LAB8_KAFKA_PORT = '59122'
$env:PORT = '58133'
$env:GRPC_PORT = '50081'
$env:READ_PORT = '58144'
~~~

Repeat the settings in each Inventory terminal. For this example use --inventory-port 58133 or omit that flag to inherit PORT. Set GRPC_PORT on probes too. Substitute the selected ports in smoke checks. Use Gateway --port 58130 and set its Inventory and dashboard origins to the REST and read ports.

Compose publishes PostgreSQL 5432 and Kafka HOST 59092 on loopback at LAB8_DB_PORT and LAB8_KAFKA_PORT. Kafka advertises that external port to host processes and kafka:9092 on the Compose network. Node and Python run on the host. Setup records both infrastructure ports in .private. Keep these settings and the project name for subsequent starts. Conflicting overrides are rejected. Protect .private with account-only permissions.

From the repository root, run the following once:

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
npm ci
npx prisma validate --config prisma7.config.ts
npm run build
python -m venv .venv
$py = '.\.venv\Scripts\python.exe'
& $py -m pip install -r requirements-grpc.txt -r dashboard/requirements.txt
& $py -m pip check
$env:LAB8_PASSWORD = & $py -c "import secrets; print(secrets.token_hex(32))"
docker compose up -d --wait
docker compose ps
```

Save the generated cluster password in approved private storage. Verify the project and its _history and _events volumes using the selected prefix. Keep `.private`, environment files and all credentials out of source control.

```powershell
& $py dashboard/setup.py
```

The installer applies the initial and additive outbox migrations to `lab8_history`. It provisions the topic, `inventory_dashboard_history`, tables and dedicated role settings. Optional approved course data requires passing the original ZIP as the single argument **instead of** the empty setup above. The ZIP is external. See `dashboard/README.md`. Never use the development seed on historical data.

Use one terminal per line from the same project root:

```powershell
.\.venv\Scripts\python.exe dashboard/start.py writer
.\.venv\Scripts\python.exe dashboard/start.py outbox
.\.venv\Scripts\python.exe dashboard/start.py consumer
.\.venv\Scripts\python.exe dashboard/start.py api
.\.venv\Scripts\python.exe docs/lab4_grpc_demo.py --inventory-port 8083
```

The writer uses its private `DATABASE_URL`. The publisher uses `PUBLISH_PASSWORD` and delivers the oldest pending version per product to `inventory.events.v1.history`. The `dashboard_history_v1` consumer records event IDs and versioned stock in one transaction before committing offsets. Duplicate delivery is expected. Never delete pending events. A separate read-only API validates the bearer supplied by the caller. The launcher loads role-specific settings for each component.

`OUTBOX_BATCH` defaults to 20, `OUTBOX_POLL_SECONDS` to 1, `READ_PORT` to 58114 and `LOW_STOCK_THRESHOLD` to 10. Wait for the projection to catch up. During an outage the read service may return stale stock. Stop writers, drain work, then interrupt remaining applications with Ctrl+C. Wait for each process to exit. The publisher closes its producer before releasing the database session. The consumer finishes the active record or leaves it for replay. Check ports before restarting. Stop this disposable project's containers with `docker compose stop kafka db` and retain volumes. Restore the same password and start Compose and the workers on subsequent runs. Do not repeat setup.

### B. Standalone REST

Provide a dedicated empty PostgreSQL database with a separate migration role and runtime role. Use `.env.example` as a template. After confirming the target, run `npm ci`, `npm run migrate:deploy -- --config prisma7.config.ts` with migration credentials, then `npm run build`. Switch to the runtime connection and run `npm start`. Set `PORT`, `NODE_ENV` and `FRONTEND_ORIGIN` as appropriate. Without a configured publisher, new outbox rows accumulate. This path does not provision Kafka or the dashboard.

## API and tests

- GET `/health`, `/health/ready` and `/api-docs` on port 8083 provide process, database and OpenAPI checks.
- GET `/api/inventory/{productId}` reads stock. POST `/api/inventory/check` accepts `items`. POST `/api/inventory/reserve` and `/api/inventory/release` require the same stable `orderId` and basket. A changed basket conflicts. There is no general edit or deletion endpoint.
- The adapter implements `inventory.order.v1.OrderInventory/CheckAvailability` on loopback port 50051. Additional methods in `docs/order_inventory.proto` remain proposals. The adapter is for trusted local use.
- GET `/api/dashboard/inventory` on port 58114 requires a bearer, takes no query parameters and returns counts, quantities, threshold, latest snapshot time and product details. Missing or invalid credentials return 401. Read failure returns 503. Keep local endpoints private. See `TEAM-CONTRACT.md`.

```powershell
npm test
.\.venv\Scripts\python.exe -m unittest discover -s dashboard -p test_publisher.py
Invoke-RestMethod http://127.0.0.1:8083/health/ready
$token = Read-Host 'Local bearer' -MaskInput
Invoke-RestMethod http://127.0.0.1:58114/api/dashboard/inventory -Headers @{Authorization="Bearer $token"}
Remove-Variable token
```

The opt-in native test suite requires a separate Windows PostgreSQL 17.12 server on 55432, NODE_ENV=test and INVENTORY_TEST_DATABASE_URL for the loopback inventory_test role and database. Set INVENTORY_TEST_DATA_DIRECTORY to the independently verified absolute local drive directory containing postmaster.pid, without a trailing separator. This variable applies only to npm run test:integration. Missing or unsafe paths, wrong process ancestry, stale PID files and schema identity failures block that suite. Never redirect it to a demonstration database or disable its safety checks. Production failover, broker redundancy, team authorization and order orchestration are outside this package.
