# Inventory Service

Inventory owns on-hand quantities, reservations and movement history. Express and Prisma execute commands in PostgreSQL. A Python gRPC adapter delegates availability checks to REST. Two database triggers write stock snapshots into a transactional outbox. A Python publisher delivers them to Kafka. A separate consumer updates a PostgreSQL read database for the Inventory dashboard.

## Quick start with Docker Compose

Use Docker Desktop with Linux containers (tested on amd64 with Compose 5.8.1). Run PowerShell from the repository root in a fresh terminal without an existing Compose configuration. No local Node installation, credentials or .env file are needed. Choose an unused project name and free ports. Keep these settings for the lifetime of the project.

```powershell
$env:COMPOSE_FILE = 'compose.inventory.yaml'
$env:COMPOSE_PROJECT_NAME = 'inventory-demo'
$env:REST_HOST_PORT = '8083'
$env:GRPC_HOST_PORT = '50051'
$env:GATEWAY_HOST_PORT = '8080'
docker compose config -q
docker compose up -d --build --wait --wait-timeout 180
docker compose ps -a
Invoke-RestMethod "http://127.0.0.1:$env:REST_HOST_PORT/health/ready"
```

The default stack starts empty. The keys and bootstrap jobs should exit with code 0. They generate credentials, apply both Prisma migrations, provision the read database and create the Kafka topic. PostgreSQL, Kafka and the dashboard stay internal. REST and gRPC bind to host loopback. Use `docker compose stop` and the same up command to resume. Preserve all seven volumes together. Avoid volume removal and never rerun the native installer against them.

### Optional local Gateway and end-to-end test

Only for a separate local deployment. For an existing team Gateway, follow [TEAM-CONTRACT.md](TEAM-CONTRACT.md). To test locally, use the same terminal and an unused sibling directory. An existing clean checkout at this revision also works. Set COLLECTIVE_GATEWAY_DIR to its api-gateway directory if located elsewhere.

```powershell
git clone https://github.com/BOULATARM/API-Gateway-and-Service-Discovery.git ../API-Gateway-and-Service-Discovery
git -C ../API-Gateway-and-Service-Discovery checkout --detach 34c800dc9d7969ca78d78d7794c3c864c0cf5688
$env:COMPOSE_PROFILES = 'gateway'
docker compose config -q
docker compose up -d --build --wait --wait-timeout 180
Invoke-RestMethod "http://127.0.0.1:$env:GATEWAY_HOST_PORT/registry/services"
Invoke-RestMethod "http://127.0.0.1:$env:GATEWAY_HOST_PORT/inventory/health/ready"
py -3.11 containers/smoke.py
docker compose stop
```

The optional smoke test requires Python 3.11 and a disposable project. It retains one synthetic product, two released reservations and their histories per successful run. It compares direct and proxied REST, gRPC, SQL, outbox, processed events and authenticated dashboard data. Keep COMPOSE_PROFILES and port variables set when resuming this configuration.

### Diagnostics and limits

Run `docker compose ps -a` and `docker compose logs --tail 50 bootstrap registration publisher consumer` with the Gateway profile active. Omit registration otherwise. Check port collisions, registry address and worker progress before retrying. Partial provisioning requires investigation. Keep the volumes intact. Protect Docker access and never share raw credentials or role files.

See [Kubernetes](kubernetes/README.md) for local kind deployment. The official Gateway has been exercised locally. Live Orders and Catalog integration, security policies and shared infrastructure remain team work. These single-node deployments require a trusted environment.

## Native execution on Windows

Start a fresh PowerShell terminal with COMPOSE_FILE and COMPOSE_PROFILES unset. Native applications use the infrastructure-only `compose.yaml`.

Use **A** for the complete lab. Use **B** for an existing standalone REST environment. Never run the standalone migrations before the fresh dashboard installer. It requires an empty database.

### A. Fresh Inventory and dashboard stack

Use a fresh Windows host with PowerShell 7, Node 24, npm 11.6.2, Python 3.11 and Docker Compose in Linux container mode. The package pins PostgreSQL 17.12 and Kafka 4.4.0. Reserve loopback ports 58432, 59092, 8083, 50051 and 58114. These are the defaults. Use fresh volumes for each installation.

For an isolated installation set these variables before Compose and setup. Choose an unused suffix of 6 to 24 lowercase letters or digits after inventorylab_. Verify the project and its volumes are new. Use distinct free decimal ports from 1 to 65535.

~~~powershell
$env:COMPOSE_PROJECT_NAME = 'inventorylab_sample01'
$env:LAB8_DB_PORT = '58462'
$env:LAB8_KAFKA_PORT = '59122'
$env:PORT = '58133'
$env:GRPC_PORT = '50081'
$env:READ_PORT = '58144'
~~~

Repeat the settings in each Inventory terminal. For this example omit --inventory-port to inherit PORT. Set GRPC_PORT on probes too. Substitute the selected ports in smoke checks. Register the selected writer URL with the Gateway.

Compose publishes PostgreSQL 5432 and Kafka HOST 59092 on loopback at LAB8_DB_PORT and LAB8_KAFKA_PORT. Kafka advertises that external port to host processes and kafka:9092 on the Compose network. Node and Python run on the host. Setup records both infrastructure ports in .private. Keep these settings and the project name for subsequent starts. Conflicting overrides are rejected. Protect .private with account-only permissions.

From the repository root, run the following once:

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
npm.cmd ci
npx.cmd prisma validate --config prisma7.config.ts
npm.cmd run build
py -3.11 -m venv .venv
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

The installer applies the initial and additive outbox migrations to `lab8_history`. It provisions the topic, `inventory_dashboard_history`, tables and dedicated role settings. Optional approved course data requires passing the original ZIP as the single argument **instead of** the empty setup above. The ZIP is external. The importer checks the exact SQLite member hash and writes snapshots in the import transaction. Start the consumer before accepting traffic and verify the projected count. Older databases need a planned snapshot and a fresh topic. Never use the development seed on historical data.

Use one terminal per line from the same project root:

```powershell
.\.venv\Scripts\python.exe dashboard/start.py writer
.\.venv\Scripts\python.exe dashboard/start.py outbox
.\.venv\Scripts\python.exe dashboard/start.py consumer
.\.venv\Scripts\python.exe dashboard/start.py api
.\.venv\Scripts\python.exe docs/lab4_grpc_demo.py
```

The writer uses its private `DATABASE_URL`. The publisher uses `PUBLISH_PASSWORD` and delivers the oldest pending version per product to `inventory.events.v1.history`. The `dashboard_history_v1` consumer records event IDs and versioned stock in one transaction before committing offsets. Duplicate delivery is expected. Never delete pending events. A separate read-only API validates the bearer supplied by the caller. The launcher loads role-specific settings for each component.

`OUTBOX_BATCH` defaults to 20, `OUTBOX_POLL_SECONDS` to 1, `READ_PORT` to 58114 and `LOW_STOCK_THRESHOLD` to 10. Wait for the projection to catch up. During an outage the read service may return stale stock. Stop writers, drain work, then interrupt remaining applications with Ctrl+C. Wait for each process to exit. The publisher closes its producer before releasing the database session. The consumer finishes the active record or leaves it for replay. Check ports before restarting. Stop this disposable project's containers with `docker compose stop kafka db` and retain volumes. Restore the same password and start Compose and the workers on subsequent runs. Do not repeat setup.

### B. Standalone REST

Provide a dedicated empty PostgreSQL database with a separate migration role and runtime role. Use `.env.example` as a template. After confirming the target, run `npm.cmd ci`, `npm.cmd run migrate:deploy -- --config prisma7.config.ts` with migration credentials, then `npm.cmd run build`. Switch to the runtime connection and run `npm.cmd start`. Set `PORT`, `NODE_ENV` and `FRONTEND_ORIGIN` as appropriate. Without a configured publisher, new outbox rows accumulate. This path does not provision Kafka or the dashboard.

## API and tests

For development without services, run the dependency, Prisma, build and virtual environment steps in A through pip check. Skip the password and setup steps. Run the first two commands in the following block for Jest and Python tests. The API examples require running services and use default ports.

- GET `/health`, `/health/ready` and `/api-docs` on port 8083 provide process, database and OpenAPI checks.
- GET `/api/inventory/{productId}` reads stock. POST `/api/inventory/check` accepts `items`. POST `/api/inventory/reserve` and `/api/inventory/release` require the same stable `orderId` and basket. A changed basket conflicts. There is no general edit or deletion endpoint.
- The adapter implements `inventory.order.v1.OrderInventory/CheckAvailability` on loopback port 50051. Additional methods in `docs/order_inventory.proto` remain proposals. The adapter is for trusted local use.
- GET `/api/dashboard/inventory` on port 58114 requires a bearer, takes no query parameters and returns counts, quantities, threshold, latest snapshot time and product details. Missing or invalid credentials return 401. Read failure returns 503. Keep local endpoints private. See `TEAM-CONTRACT.md`.

```powershell
npm.cmd test
.\.venv\Scripts\python.exe -m unittest discover -s dashboard -p test_publisher.py
Invoke-RestMethod http://127.0.0.1:8083/health/ready
$token = (Get-Content -Raw .private/api | ConvertFrom-Json).READ_TOKEN
Invoke-RestMethod http://127.0.0.1:58114/api/dashboard/inventory -Headers @{Authorization="Bearer $token"}
Remove-Variable token
```

For an empty native installation, run `./.venv/Scripts/python.exe docs/lab4_grpc_demo.py --probe 1 1 false`.

The opt-in native test suite requires a separate Windows PostgreSQL 17.12 server on 55432, NODE_ENV=test and INVENTORY_TEST_DATABASE_URL for the loopback inventory_test role and database. Set INVENTORY_TEST_DATA_DIRECTORY to the independently verified absolute local drive directory containing postmaster.pid, without a trailing separator. This variable applies only to npm.cmd run test:integration. Missing or unsafe paths, wrong process ancestry, stale PID files and schema identity failures block that suite. Never redirect it to a demonstration database or disable its safety checks.

Use a non-superuser test role with permission to create schemas in its own database. Run in a dedicated terminal with no application credentials. Supply the URL with a percent-encoded password and no query string or fragment.

```powershell
$env:NODE_ENV = 'test'
$env:INVENTORY_TEST_DATA_DIRECTORY = Read-Host 'Verified test data directory'
$env:INVENTORY_TEST_DATABASE_URL = Read-Host 'Dedicated test connection URL' -MaskInput
try { npm.cmd run test:integration }
finally { Remove-Item Env:INVENTORY_TEST_DATABASE_URL,Env:INVENTORY_TEST_DATA_DIRECTORY,Env:NODE_ENV }
```

Production failover, broker redundancy, team authorization and order orchestration are outside this package.

## Collective Gateway on Windows

The collective FastAPI Gateway registers one base URL per service. To expose the independent read API through that URL, set `$env:INVENTORY_DASHBOARD_PORT = '58114'` in the writer terminal before starting the writer. Match the read API's actual READ_PORT. Omit the variable to keep the writer standalone. The optional GET relay connects only to loopback, forwards the caller's Authorization header and query string, refuses redirects and times out after eight seconds. Keep the read token with the caller. Never put it in the registry.

For a local Gateway on port 8080, register the running writer after each Gateway start. The registry is in memory. Use a single Gateway worker and keep this unauthenticated lab registry on loopback.

```powershell
$registration = @{ name = 'inventory-service'; address = 'http://127.0.0.1:8083' }
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8080/registry/register' -ContentType 'application/json' -Body ($registration | ConvertTo-Json)
Invoke-RestMethod 'http://127.0.0.1:8080/inventory/health/ready'
```

Prefix the original paths with `/inventory`, for example `/inventory/api/inventory/check` or `/inventory/api/dashboard/inventory`. The Gateway removes the first segment. The writer does not depend on the Gateway. A registry miss or a Gateway transport timeout returns 503. The dashboard relay returns 503 for an unavailable read API and 504 on its own timeout.
