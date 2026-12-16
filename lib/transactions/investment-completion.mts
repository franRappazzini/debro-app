export function completesActiveInvestment(result: { status: string; stage?: string; settlement?: unknown; wasPending?: boolean }, tracked: boolean) {
  return result.status === "finalized" && result.stage === "investment-finalized" && Boolean(result.settlement) &&
    (tracked || result.wasPending === true);
}

export function completionKey(userId: string, operationId: string) {
  return `debro:mainnet:investment:acknowledged:${encodeURIComponent(userId)}:${operationId}`;
}

const shown = new Set<string>();
export function claimCompletion(key: string, storage?: Pick<Storage, "getItem">) {
  if (shown.has(key)) return false;
  try { if (storage?.getItem(key) === "1") return false; } catch { /* Storage can be unavailable. */ }
  shown.add(key);
  return true;
}
