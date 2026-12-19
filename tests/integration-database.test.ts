import { Client } from "pg";
import { readFile, stat } from "node:fs/promises";
import { requireTestDatabaseIdentity, requireTestDatabaseUrl } from "./integration-database";
import { campaignPoolConfig, cleanupCampaignSchema, createCampaignSchema } from "./integration-schema";

jest.mock("node:child_process", () => ({ execFile: jest.fn() }));
jest.mock("node:fs/promises", () => ({ readFile: jest.fn(), stat: jest.fn() }));

describe("Inventory integration database guard", () => {
  test("accepts only an explicit local test database", () => {
    const url = "postgresql://inventory_test@127.0.0.1:55432/inventory_test";
    expect(requireTestDatabaseUrl(url, "test")).toBe(url);
    const ipv6Url = "postgresql://inventory_test@[::1]:55432/inventory_test";
    expect(requireTestDatabaseUrl(ipv6Url, "test")).toBe(ipv6Url);
  });

  test.each([
    undefined,
    "postgresql://inventory_test@127.0.0.1:55432/inventory_db",
    "postgresql://inventory_test@127.0.0.1:55432/inventory_prod",
    "postgresql://inventory_test@db.example.test:55432/inventory_test",
    "postgresql://inventory_test@127.0.0.1:55432/inventory_test?options=-csearch_path%3Dpublic",
    "postgresql://inventory_test@127.0.0.1:55432/inventory_test?schema=public",
    "postgresql://inventory_test@127.0.0.1:55432/inventory_test#fragment",
    "postgresql://inventory_test@localhost:55432/inventory_test",
    "postgresql://other_role@127.0.0.1:55432/inventory_test",
    "postgresql://inventory_test@127.0.0.1:5432/inventory_test",
    "postgresql://inventory_test@127.0.0.1/inventory_test",
    "https://localhost/inventory_test"
  ])("rejects unsafe or missing configuration %#", (url) => {
    expect(() => requireTestDatabaseUrl(url, "test")).toThrow("INVENTORY_TEST_DATABASE_URL");
  });

  test("rejects a test database URL in production", () => {
    expect(() => requireTestDatabaseUrl("postgresql://inventory_test@127.0.0.1:55432/inventory_test", "production"))
      .toThrow("NODE_ENV=test");
  });

  test("omits credentials from malformed URL errors", () => {
    expect(() => requireTestDatabaseUrl("postgresql://user:example-credential@:/", "test"))
      .toThrow(/^Integration tests require NODE_ENV=test and an explicit INVENTORY_TEST_DATABASE_URL for the local inventory_test database\.$/);
  });
});

describe("Inventory test cluster identity", () => {
  const identity = { database: "inventory_test", role: "inventory_test", port: 55432, version: "17.12", backend_pid: 2500 };
  const pidFile = "8452\r\nQ:\\fixture\\Data\r\n1797280325\r\n55432\r\n";
  const readPidFile = jest.mocked(readFile);
  const runProcessCheck = jest.requireMock<{ execFile: jest.Mock }>("node:child_process").execFile;
  const query = jest.fn();
  const mismatch = "The connection is not to the dedicated PostgreSQL 17.12 Inventory test cluster.";

  const previous = process.env.INVENTORY_TEST_DATA_DIRECTORY;
  afterEach(() => {
    if (previous === undefined) delete process.env.INVENTORY_TEST_DATA_DIRECTORY;
    else process.env.INVENTORY_TEST_DATA_DIRECTORY = previous;
  });

  test.each([undefined, "", "relative", "Q:/", "Q:/../Data", "//host/share", "Q:/data."])(
    "rejects missing or unsafe data directory %#", async value => {
      if (value === undefined) delete process.env.INVENTORY_TEST_DATA_DIRECTORY;
      else process.env.INVENTORY_TEST_DATA_DIRECTORY = value;
      await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
      expect(query).not.toHaveBeenCalled();
    });

  beforeEach(() => {
    process.env.INVENTORY_TEST_DATA_DIRECTORY = "Q:/fixture/Data";
    query.mockResolvedValue({ rows: [identity] });
    readPidFile.mockResolvedValue(pidFile);
    jest.mocked(stat).mockResolvedValue({ mtimeMs: 1797280327152 } as Awaited<ReturnType<typeof stat>>);
    runProcessCheck.mockImplementation((_file, _args, _options, callback) => callback(null, { stdout: "8452 1797280325531\r\n" }));
  });

  test("matches the connected backend to the dedicated postmaster without reading restricted settings", async () => {
    await expect(requireTestDatabaseIdentity({ query })).resolves.toBeUndefined();
    expect(query.mock.calls[0][0]).toContain("pg_backend_pid()");
    expect(query.mock.calls[0][0]).not.toContain("data_directory");
    expect(readPidFile).toHaveBeenCalledWith("Q:\\fixture\\Data\\postmaster.pid", "utf8");
    expect(runProcessCheck.mock.calls[0][1][3]).toContain("ProcessId = 2500");
  });

  test.each([
    { database: "inventory_db" },
    { role: "inventory_user" },
    { port: 5432 },
    { version: "17.11" },
    { backend_pid: 0 }
  ])("fails before OS inspection if the connected identity is wrong (%j)", async (override) => {
    query.mockResolvedValue({ rows: [{ ...identity, ...override }] });
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
    expect(readPidFile).not.toHaveBeenCalled();
  });

  test.each([
    "8452\nQ:/other/Data\n1797280325\n55432\n",
    "8452\nQ:/fixture/Data\n1797280325\n5432\n",
    ""
  ])("rejects an invalid or mismatched postmaster file", async (contents) => {
    readPidFile.mockResolvedValue(contents);
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
    expect(runProcessCheck).not.toHaveBeenCalled();
  });

  test("rejects another backend parent", async () => {
    runProcessCheck.mockImplementation((_file, _args, _options, callback) => callback(null, { stdout: "9999 1797280325531\n" }));
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
  });

  test("rejects a recycled postmaster PID that is newer than the lock file", async () => {
    runProcessCheck.mockImplementation((_file, _args, _options, callback) => callback(null, { stdout: "8452 1797280327153\n" }));
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
  });

  test("fails closed without exposing process lookup details", async () => {
    runProcessCheck.mockImplementation((_file, _args, _options, callback) => callback(new Error("child detail")));
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(new RegExp(`^${mismatch.replace(".", "\\.")}$`));
  });

  test("fails closed if the postmaster file is unreadable", async () => {
    readPidFile.mockRejectedValue(new Error("EACCES"));
    await expect(requireTestDatabaseIdentity({ query })).rejects.toThrow(mismatch);
  });

  const campaign = { name: `inventory_suite_${"a".repeat(32)}`, oid: "100", ownerOid: "200" };
  const catalogIdentity = { oid: campaign.oid, owner_oid: campaign.ownerOid, owned: true };
  const client = Object.assign(new Client(), { query });

  test("the pool connection hook rejects a different cluster before inspecting the schema", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...identity, database: "inventory_db" }] });
    const hook = campaignPoolConfig("unused", campaign).onConnect!;
    await expect(hook(client)).rejects.toThrow(mismatch);
    expect(query).toHaveBeenCalledTimes(1);
  });

  test("the pool connection hook rejects a matching name with a different schema OID", async () => {
    query.mockResolvedValueOnce({ rows: [identity] })
      .mockResolvedValueOnce({ rows: [{ ...catalogIdentity, oid: "101" }] });
    const hook = campaignPoolConfig("unused", campaign).onConnect!;
    await expect(hook(client)).rejects.toThrow("Inventory campaign schema identity or ownership changed.");
    expect(query).toHaveBeenCalledTimes(2);
  });

  test("failed server identity sends no campaign schema creation or cleanup SQL", async () => {
    query.mockResolvedValue({ rows: [{ ...identity, database: "inventory_db" }] });
    await expect(createCampaignSchema(client)).rejects.toThrow(mismatch);
    await expect(cleanupCampaignSchema(client, campaign)).rejects.toThrow(mismatch);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.every(([sql]) => sql.includes("pg_backend_pid()"))).toBe(true);
  });

  test("cleanup rolls back a mismatch after the rename without issuing any DROP", async () => {
    query.mockResolvedValueOnce({ rows: [identity] })
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [] }) // SET LOCAL
      .mockResolvedValueOnce({ rows: [catalogIdentity] })
      .mockResolvedValueOnce({ rows: [] }) // ALTER SCHEMA
      .mockResolvedValueOnce({ rows: [{ ...catalogIdentity, oid: "101" }] });
    await expect(cleanupCampaignSchema(client, campaign)).rejects.toThrow("Inventory campaign schema identity or ownership changed.");
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements.some((sql) => sql.startsWith("ALTER SCHEMA"))).toBe(true);
    expect(statements.some((sql) => sql.startsWith("DROP"))).toBe(false);
    expect(statements.at(-1)).toBe("ROLLBACK");
  });
});
