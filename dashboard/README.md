# Inventory-owned dashboard and isolated installation

For an alternate project or ports follow the root README before provisioning. The examples here use defaults.

Run from the Inventory package root in PowerShell on a **fresh host** with Node 24, Python 3.11, Docker Compose and ports 58432, 59092, 8083, 50051 and 58114 free. Do not point setup at the active demonstration. By default this package uses project inventorylab and its own named volumes. It requires an empty database and a fresh topic. Keep the generated cluster password and .private directory in protected local storage. Never publish them.

~~~powershell
npm ci
npx prisma generate --config prisma7.config.ts
npx tsc -p tsconfig.json
python -m pip install -r requirements-grpc.txt -r dashboard/requirements.txt
$env:LAB8_PASSWORD=python -c "import secrets;print(secrets.token_hex(32))"
docker compose up -d --wait
python dashboard/setup.py
~~~

For optional initial stock pass the approved historical course ZIP as the single argument to setup **instead** of running setup empty. No archive or seed data is packaged. The utility verifies its exact SQLite member hash and creates snapshots in the same transaction as imports. A new consumer replays the created events from earliest. Start it before enabling client traffic. Confirm the expected count through the API. For existing data predating outbox publication, an operator-controlled snapshot and fresh topic are required. Do not run this installer on an existing database.

Run each command below in a separate terminal. The Gateway is an independent package. Press Ctrl+C in reverse order to stop workers. Keep both named volumes. Use the same environment password when restarting Compose. No setup rerun is needed.

~~~powershell
python dashboard/start.py writer
python dashboard/start.py outbox
python dashboard/start.py consumer
python dashboard/start.py api
python docs/lab4_grpc_demo.py --inventory-port 8083
~~~

Check http://127.0.0.1:8083/health/ready, then run python docs/lab4_grpc_demo.py --probe 1 1 true if product 1 has stock. For an empty installation the expected result is false. Retrieve the dashboard on port 58114 with the private token.

~~~powershell
$key=(Get-Content -Raw .private/api | ConvertFrom-Json).READ_TOKEN
Invoke-RestMethod http://127.0.0.1:58114/api/dashboard/inventory -Headers @{Authorization="Bearer $key"}
python -m unittest discover -s dashboard -p test_publisher.py
~~~

The publisher uses inventory.events.v1.history on 127.0.0.1:59092 by default, database lab8_history and a single active worker. Configure OUTBOX_BATCH and OUTBOX_POLL_SECONDS if needed. Consumer group dashboard_history_v1 owns inventory_dashboard_history. The API uses READ_PORT and LOW_STOCK_THRESHOLD, default 58114 and 10. A shared host is for academic use only. See TEAM-CONTRACT.md for failure and retry semantics.
