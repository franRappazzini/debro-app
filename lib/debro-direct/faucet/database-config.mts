/**
 * Server-only faucet database configuration and connection factory.
 *
 * This module takes an explicit URL and never reads process.env; the only
 * environment-facing entry point is `database.mts`, which is marked
 * `server-only`. Keeping validation here lets Node tests exercise the failure
 * modes without importing a client-component-guarded module.
 *
 * Never log or return the connection string: error messages use generic text.
 */

import postgres from "postgres";

export type FaucetSql = ReturnType<typeof postgres>;

export const FAUCET_DATABASE_URL_ENV = "DEBRO_DIRECT_FAUCET_DATABASE_URL";

const allowedProtocols = new Set(["postgres:", "postgresql:"]);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const secureSslModes = new Set(["require", "verify-ca", "verify-full"]);

export interface FaucetConnectionOptions {
  readonly max?: number;
  readonly connectTimeout?: number;
  readonly idleTimeout?: number;
}

function invalid(message: string): never {
  throw new Error(`Invalid ${FAUCET_DATABASE_URL_ENV}: ${message}`);
}

function decodePart(value: string, label: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    invalid(`${label} is not encoded correctly`);
  }
}

/** Parse and validate without ever echoing the supplied value. */
export function parseFaucetDatabaseUrl(url: string): URL {
  if (typeof url !== "string" || url.trim() === "") {
    invalid("a non-empty value is required");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    invalid("value is not a valid URL");
  }
  if (!allowedProtocols.has(parsed.protocol)) invalid("only PostgreSQL URLs are accepted");
  if (parsed.hostname === "") invalid("a host is required");
  if (decodePart(parsed.username, "user") === "") invalid("a user is required");
  if (decodePart(parsed.password, "password") === "") invalid("a password is required");
  if (databaseName(parsed.pathname) === "") invalid("an explicit database name is required");
  return parsed;
}

/** The database name comes from the URL; it is never assumed or hardcoded. */
export function databaseName(pathname: string): string {
  if (!pathname.startsWith("/") || pathname.length < 2) return "";
  return decodePart(pathname.slice(1), "database");
}

/** Fail closed when the dedicated variable is missing or malformed. */
export function resolveFaucetDatabaseUrl(env: Record<string, string | undefined>): string {
  const value = env[FAUCET_DATABASE_URL_ENV];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${FAUCET_DATABASE_URL_ENV} is required`);
  }
  parseFaucetDatabaseUrl(value);
  return value;
}

/**
 * Create a dedicated client for the faucet. Remote connections must use TLS;
 * only loopback hosts may explicitly opt out for disposable test databases.
 * There is no fallback host, branch or database.
 */
export function createFaucetSql(
  url: string,
  options: FaucetConnectionOptions = {},
): FaucetSql {
  const parsed = parseFaucetDatabaseUrl(url);
  const loopback = loopbackHosts.has(parsed.hostname.toLowerCase());
  const sslMode = parsed.searchParams.get("sslmode");

  let ssl: false | { readonly rejectUnauthorized: boolean };
  if (sslMode === null) {
    ssl = loopback ? false : { rejectUnauthorized: true };
  } else if (sslMode === "disable") {
    if (!loopback) invalid("TLS is required for non-loopback hosts");
    ssl = false;
  } else if (secureSslModes.has(sslMode)) {
    ssl = { rejectUnauthorized: true };
  } else {
    invalid("unsupported sslmode");
  }

  const portText = parsed.port;
  const port = portText === "" ? 5432 : Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalid("port is out of range");

  return postgres({
    host: parsed.hostname,
    port,
    database: databaseName(parsed.pathname),
    username: decodePart(parsed.username, "user"),
    password: decodePart(parsed.password, "password"),
    ssl,
    // Neon pooler compatibility: no server-side prepared statements.
    prepare: false,
    max: options.max ?? 4,
    idle_timeout: options.idleTimeout ?? 10,
    connect_timeout: options.connectTimeout ?? 5,
    // Never print server notices (or any connection detail) to logs.
    onnotice: () => {},
  });
}
