// SEC network jobs and the snapshot reader use the one approved gecko database.
// Other environments remain offline until a separately coordinated policy exists.
export function edgarDatabaseUrl(env:Record<string,string|undefined>):string|undefined {
  return env.DEBRO_ENVIRONMENT==='gecko-mainnet' && env.DEBRO_CANARY_NETWORK==='mainnet' ? env.DEBRO_CANARY_DATABASE_URL : undefined;
}
