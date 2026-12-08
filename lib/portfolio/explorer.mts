/** Public Solana Explorer links. Pure display helpers: no RPC and no custody. */
export const SOLANA_EXPLORER_BASE = "https://explorer.solana.com";

/** Token program IDs, matching the server-side mint verification. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export type TokenProgramKind = "spl-token" | "token-2022" | "unknown";
export type ExplorerAccount = {
  address: string;
  program: string;
  state: "initialized" | "frozen" | "unknown";
  /** True only when the server derived and matched the ATA; undefined is unknown, never assumed. */
  isAta?: boolean;
};

type AccountEvidence = ExplorerAccount & { owner: string; mint: string };

const base58Address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;

export function tokenProgramKind(program: string): TokenProgramKind {
  if (program === TOKEN_PROGRAM_ID) return "spl-token";
  if (program === TOKEN_2022_PROGRAM_ID) return "token-2022";
  return "unknown";
}

/** Mainnet has no cluster parameter; Devnet must be explicit. Invalid addresses never become links. */
export function tokenAccountExplorerUrl(account: string, cluster: "mainnet" | "devnet"): string | null {
  if (!base58Address.test(account)) return null;
  const suffix = cluster === "devnet" ? "?cluster=devnet" : "";
  return `${SOLANA_EXPLORER_BASE}/account/${account}${suffix}`;
}

/**
 * Every verified token account backing a position: exact mint, owner in the
 * verified wallet set, deduplicated by address. The ATA, when known, is first;
 * other accounts stay visible so an ATA never implies the whole holding.
 */
export function positionAccounts(
  tokenAccounts: readonly AccountEvidence[] | undefined,
  wallets: readonly string[],
  mint: string | null | undefined,
): ExplorerAccount[] {
  if (!tokenAccounts?.length || !mint || !wallets.length) return [];
  const owners = new Set(wallets);
  const seen = new Set<string>();
  const accounts: ExplorerAccount[] = [];
  for (const account of tokenAccounts) {
    if (account.mint !== mint || !owners.has(account.owner) || seen.has(account.address)) continue;
    seen.add(account.address);
    accounts.push({ address: account.address, program: account.program, state: account.state,
      ...(account.isAta === undefined ? {} : { isAta: account.isAta }) });
  }
  return accounts.sort((a, b) => Number(b.isAta === true) - Number(a.isAta === true) ||
    Number(a.state !== "initialized") - Number(b.state !== "initialized") || a.address.localeCompare(b.address));
}
