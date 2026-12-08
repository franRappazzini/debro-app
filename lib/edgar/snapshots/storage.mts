// PostgreSQL undefined_table / invalid_schema_name: the additive migration is absent.
export function missingStorage(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
  return code === '42P01' || code === '3F000';
}
