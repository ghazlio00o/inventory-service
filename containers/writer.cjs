const { readFileSync } = require("node:fs");
const cfg = JSON.parse(readFileSync("/run/role/config", "utf8"));
const url = new URL(cfg.DATABASE_URL);
if (url.host !== "db:5432" || url.username !== "lab8_writer" || url.pathname !== "/lab8_history") {
  throw new Error("Wrong Inventory writer configuration");
}
process.env.DATABASE_URL = cfg.DATABASE_URL;
require("./dist/src/server.js");
