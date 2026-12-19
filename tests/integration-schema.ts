import { randomUUID } from "node:crypto";
import type { Client, PoolConfig } from "pg";
import { requireTestDatabaseIdentity } from "./integration-database";

type CampaignSchema = Readonly<{ name: string; oid: string; ownerOid: string }>;

type SchemaIdentity = { oid: string; owner_oid: string; owned: boolean };

const inventoryTables = ["stock_movement", "reservation_item", "reservation", "inventory"];
const testFunctions = ["fail_second_movement", "fail_with_serialization_conflict", "fail_release_with_serialization_conflict"];
const testSequences = ["retry_attempt_counter", "release_retry_attempt_counter"];
const inventoryTypes = ["ReservationStatus", "StockMovementType"];

async function schemaIdentity(client: Pick<Client, "query">, name: string) {
  const { rows: [row] } = await client.query<SchemaIdentity>(`
    SELECT oid::text, nspowner::text AS owner_oid,
           nspowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user) AS owned
      FROM pg_catalog.pg_namespace WHERE nspname = $1
  `, [name]);
  return row;
}

function schemaIdentifier(name: string) {
  if (!/^inventory_(suite|cleanup)_[0-9a-f]{32}$/.test(name)) {
    throw new Error("Invalid Inventory campaign schema name.");
  }
  return `"${name}"`;
}

async function requireOwnedSchema(client: Pick<Client, "query">, campaign: CampaignSchema, name = campaign.name) {
  const actual = await schemaIdentity(client, name);
  if (!actual?.owned || actual.oid !== campaign.oid || actual.owner_oid !== campaign.ownerOid) {
    throw new Error("Inventory campaign schema identity or ownership changed.");
  }
}

async function schemaTransaction<T>(admin: Client, operation: () => Promise<T>) {
  await admin.query("BEGIN");
  try {
    await admin.query("SET LOCAL lock_timeout = '5s'");
    const result = await operation();
    await admin.query("COMMIT");
    return result;
  } catch (error) {
    await admin.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function createCampaignSchema(admin: Client): Promise<CampaignSchema> {
  await requireTestDatabaseIdentity(admin);
  const name = `inventory_suite_${randomUUID().replaceAll("-", "")}`;
  return schemaTransaction(admin, async () => {
    await admin.query(`CREATE SCHEMA ${schemaIdentifier(name)}`);
    const created = await schemaIdentity(admin, name);
    if (!created?.owned) throw new Error("Could not verify ownership of the created Inventory campaign schema.");
    return Object.freeze({ name, oid: created.oid, ownerOid: created.owner_oid });
  });
}

export function campaignPoolConfig(connectionString: string, campaign: CampaignSchema): PoolConfig {
  return {
    connectionString,
    connectionTimeoutMillis: 5000,
    options: `-c search_path=${schemaIdentifier(campaign.name)}`,
    // pg-pool awaits this for each physical connection before making it available to Prisma.
    async onConnect(client) {
      await requireTestDatabaseIdentity(client);
      await requireOwnedSchema(client, campaign);
      const { rows: [row] } = await client.query<{ schema: string }>("SELECT current_schema() AS schema");
      if (row?.schema !== campaign.name) throw new Error("Prisma is outside the isolated Inventory test schema.");
    }
  };
}

export async function cleanupCampaignSchema(admin: Client, campaign: CampaignSchema): Promise<void> {
  await requireTestDatabaseIdentity(admin);
  const original = schemaIdentifier(campaign.name);
  const cleanupName = `inventory_cleanup_${randomUUID().replaceAll("-", "")}`;
  const cleanup = schemaIdentifier(cleanupName);
  await schemaTransaction(admin, async () => {
    await requireOwnedSchema(admin, campaign);
    // Reserve a private name inside this transaction and recheck the renamed object's identity.
    await admin.query(`ALTER SCHEMA ${original} RENAME TO ${cleanup}`);
    await requireOwnedSchema(admin, campaign, cleanupName);
    const { rows: [row] } = await admin.query<{ partitioned: boolean }>(`
      SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class
                     WHERE relnamespace = $1::oid AND relkind = 'p') AS partitioned
    `, [campaign.oid]);
    if (row.partitioned) throw new Error("Refusing to clean an Inventory schema containing partitioned tables.");
    const qualified = (names: string[], suffix = "") => names.map((name) => `${cleanup}."${name}"${suffix}`).join(", ");
    // RESTRICT preserves dependencies outside this schema. Any unexpected object rolls back the entire cleanup.
    await admin.query(`DROP TABLE IF EXISTS ${qualified(inventoryTables)} RESTRICT`);
    await admin.query(`DROP FUNCTION IF EXISTS ${qualified(testFunctions, "()")} RESTRICT`);
    await admin.query(`DROP SEQUENCE IF EXISTS ${qualified(testSequences)} RESTRICT`);
    await admin.query(`DROP TYPE IF EXISTS ${qualified(inventoryTypes)} RESTRICT`);
    await admin.query(`DROP SCHEMA ${cleanup} RESTRICT`);
  });
}
