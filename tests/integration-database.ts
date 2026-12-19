import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { Client } from "pg";

const TEST_DATABASE_NAME = "inventory_test";
const TEST_DATABASE_PORT = 55432;
const TEST_SERVER_VERSION = "17.12";
function testDataDirectory(): string {
  const dir = (process.env.INVENTORY_TEST_DATA_DIRECTORY ?? "").replace(/\\/g, "/");
  if (!/^[A-Za-z]:\/[^/]+(?:\/[^/]+)*$/.test(dir) ||
      dir.slice(3).split("/").some(part => /[:*?"<>|\x00-\x1f]|[. ]$/.test(part) || part.trim() !== part)) {
    throw new Error("Invalid INVENTORY_TEST_DATA_DIRECTORY");
  }
  return dir;
}
const runFile = promisify(execFile);

type TestDatabaseIdentity = {
  database: string;
  role: string;
  port: number;
  version: string;
  backend_pid: number;
};

export function requireTestDatabaseUrl(value: string | undefined, runtime: string | undefined): string {
  const message = "Integration tests require NODE_ENV=test and an explicit INVENTORY_TEST_DATABASE_URL for the local inventory_test database.";
  if (runtime !== "test" || !value) throw new Error(message);

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(message);
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.port !== String(TEST_DATABASE_PORT) ||
    url.username !== "inventory_test" ||
    url.pathname !== `/${TEST_DATABASE_NAME}` ||
    url.search || url.hash
  ) {
    throw new Error(message);
  }
  return url.href;
}

// Bind the authenticated backend to the postmaster in the dedicated Windows data directory.
export async function requireTestDatabaseIdentity(client: Pick<Client, "query">): Promise<void> {
  const message = "The connection is not to the dedicated PostgreSQL 17.12 Inventory test cluster.";
  try {
    const TEST_DATA_DIRECTORY = testDataDirectory();
    const { rows: [target] } = await client.query<TestDatabaseIdentity>(`
      SELECT current_database() AS database,
             current_user AS role,
             inet_server_port() AS port,
             current_setting('server_version') AS version,
             pg_backend_pid() AS backend_pid
    `);
    if (
      target?.database !== TEST_DATABASE_NAME ||
      target.role !== TEST_DATABASE_NAME ||
      target.port !== TEST_DATABASE_PORT ||
      target.version !== TEST_SERVER_VERSION ||
      !Number.isSafeInteger(target.backend_pid) ||
      target.backend_pid <= 0
    ) throw new Error(message);

    const pidFile = win32.join(TEST_DATA_DIRECTORY, "postmaster.pid");
    const [postmasterPid, dataDirectory, , port] = (await readFile(pidFile, "utf8")).split(/\r?\n/);
    if (
      !/^[1-9]\d*$/.test(postmasterPid) ||
      dataDirectory?.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() !== TEST_DATA_DIRECTORY.toLowerCase() ||
      port !== String(TEST_DATABASE_PORT)
    ) throw new Error(message);

    const { mtimeMs } = await stat(pidFile);
    const { stdout } = await runFile("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      [
        "$ErrorActionPreference = 'Stop';",
        `$backend = Get-CimInstance Win32_Process -Filter "Name = 'postgres.exe' AND ProcessId = ${target.backend_pid}";`,
        "if ($null -eq $backend) { exit 1 }; $parentPid = $backend.ParentProcessId;",
        '$postmaster = Get-CimInstance Win32_Process -Filter "Name = \'postgres.exe\' AND ProcessId = $parentPid";',
        "if ($null -eq $postmaster) { exit 1 };",
        "'{0} {1}' -f $postmaster.ProcessId, ([DateTimeOffset]::new($postmaster.CreationDate)).ToUnixTimeMilliseconds()"
      ].join(" ")
    ], { timeout: 5000, windowsHide: true, encoding: "utf8" });
    const [parentPid, creationTime] = stdout.trim().split(/\s+/);
    // A stale lock file cannot identify a postmaster that started after the file was written.
    if (parentPid !== postmasterPid || !/^[1-9]\d*$/.test(creationTime) || Number(creationTime) > mtimeMs) {
      throw new Error(message);
    }
  } catch {
    throw new Error(message);
  }
}
