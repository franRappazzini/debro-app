import { readFile } from "node:fs/promises";

const migrations = [
  "0001_transaction_journal",
  "0002_offline_investment_lifecycle",
  "0003_mainnet_readiness",
  "0004_canary_investment_lifecycle",
  "0005_general_canary_execution",
  "0006_replace_unsubmitted_continuations",
  "0008_canary_consent_provenance",
  "0011_jupiter_managed_orders",
];

// Produce one transaction from the reviewed historical migrations. The
// quota-only target already owns the namespace and 0007's table.
const migrationBodies = await Promise.all(migrations.map(async (name, index) => {
  const source = await readFile(new URL(`../db/migrations/${name}.sql`, import.meta.url), "utf8");
  const wrapped = /^BEGIN;\n([\s\S]+)\nCOMMIT;\s*$/u.exec(source);
  if (!wrapped || /^\s*(?:BEGIN|COMMIT|ROLLBACK);/imu.test(wrapped[1])) {
    throw new Error(`Unexpected transaction boundaries in ${name}`);
  }
  let body = wrapped[1];
  if (index === 0) {
    const schema = "CREATE SCHEMA debro_transactions;\n";
    if (!body.startsWith(schema)) throw new Error("Unexpected transaction namespace bootstrap");
    body = body.slice(schema.length);
  }
  return `-- ${name}\n${body.trim()}`;
}));

const readSQL = (file) => readFile(new URL(`../db/development-transactions/${file}.sql`, import.meta.url), "utf8");
const [preflight, development] = await Promise.all([readSQL("preflight"), readSQL("prepare")]);
process.stdout.write(["BEGIN;", preflight, ...migrationBodies, development, "COMMIT;"].join("\n\n") + "\n");
