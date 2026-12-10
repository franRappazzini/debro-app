// SEC network jobs and the snapshot reader use the one approved gecko database.
// Other environments remain offline until a separately coordinated policy exists.
export function edgarDatabaseUrl(env:Record<string,string|undefined>):string|undefined {
  return env.DEBRO_ENVIRONMENT==='gecko-mainnet' && env.DEBRO_CANARY_NETWORK==='mainnet' ? env.DEBRO_CANARY_DATABASE_URL : undefined;
}
export type DatabaseIdentity = { database: string; role: string };
// Unattended refresh must not write as the provider's owner role. Optional
// expectations let a deployment pin the exact database and runtime role.
export function runtimeDatabaseGuard(identity: DatabaseIdentity, env: Record<string, string | undefined>): { ok: true } | { ok: false; reason: string } {
  if (!identity.database || !identity.role) return { ok: false, reason: 'database_identity_unavailable' };
  if (identity.role === 'neondb_owner') return { ok: false, reason: 'owner_role_not_allowed' };
  const database = env.SEC_EDGAR_EXPECTED_DATABASE;
  if (database && identity.database !== database) return { ok: false, reason: 'unexpected_database' };
  const role = env.SEC_EDGAR_EXPECTED_ROLE;
  if (role && identity.role !== role) return { ok: false, reason: 'unexpected_role' };
  return { ok: true };
}
