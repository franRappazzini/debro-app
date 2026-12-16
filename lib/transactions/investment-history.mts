import { signature } from "@solana/kit";
import type { Sql } from "postgres";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { decimalAmount } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import { canonicalDigest } from "./reconciliation.mts";

export type HistoryLeg = {
  signature: string | null;
  usdc: string | null;
  nativeCosts: string | null;
  outputFee?: string | null;
};

export type InvestmentHistoryPage = {
  network: "mainnet";
  trades: {
    id: string;
    asset: { mint: string; symbol: string | null };
    side: "buy" | "sell";
    blockTimeMs: number | null;
    quantity: string | null;
    investment: HistoryLeg;
    // undefined means direct trade, null means a linked funding receipt is unavailable.
    funding?: (HistoryLeg & { solReceived: string | null }) | null;
  }[];
  nextCursor: string | null;
};

const pageSize = 15;
const cursorPattern = /^(0|[1-9]\d{0,19})\.([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/u;
export function parseHistoryCursor(value: string) {
  const match = cursorPattern.exec(value);
  if (!match || atoms(match[1]) === null) return null;
  return { slot: match[1], id: match[2] };
}

function atoms(value: unknown) {
  try { return u64(value); } catch { return null; }
}

// A persisted scaled-UI factor is binary64 expressed as a rational, not u64
// token atoms. Its denominator can include both the binary scale and decimals.
function scaleFactor(value: unknown) {
  return typeof value === "string" && /^[1-9][0-9]{0,599}$/u.test(value) ? BigInt(value) : null;
}

function amount(value: unknown, decimals: number) {
  const parsed = atoms(value);
  return parsed === null ? null : decimalAmount(parsed, decimals);
}

type Receipt = {
  signature?: string;
  blockTimeMs?: number;
  inputDebitAtoms?: string;
  outputCreditAtoms?: string;
  userNetworkLamports?: string;
  userSetupLamports?: string;
  platformFeeAtoms?: string;
};

type Row = {
  id: string;
  sort_slot: string;
  side: "buy" | "sell";
  mint: string;
  receipt: Receipt;
  signature: string | null;
  funding_receipt: Receipt | null;
  funding_signature: string | null;
  kind: "direct" | "investment";
  payload: { order?: { terms?: { assetMint?: string; assetDecimals?: number;
    quantityScale?: { numerator: string; denominator: string } } } };
  review_commitment: string;
  format: "current-v2" | "legacy" | "managed";
};

function historyLeg(receipt: Receipt, canonical: string | null, usdc: unknown,
  formatOutputFee: (fee: bigint) => string | null): HistoryLeg {
  let verifiedSignature = null;
  if (canonical && receipt.signature === canonical) {
    try { verifiedSignature = signature(canonical); } catch { /* Older evidence may lack a usable signature. */ }
  }
  const network = atoms(receipt.userNetworkLamports), setup = atoms(receipt.userSetupLamports);
  // The reconciliation's platformFeeAtoms is the independently verified
  // output sweep. Any input-side fee remains part of the exact wallet debit.
  const outputFee = atoms(receipt.platformFeeAtoms);
  return { signature: verifiedSignature, usdc: amount(usdc, walletNetworks.mainnet.usdcDecimals),
    nativeCosts: network === null || setup === null ? null : decimalAmount(network + setup, 9),
    ...(outputFee !== null && outputFee > BigInt(0) && { outputFee: formatOutputFee(outputFee) }) };
}

function toTrade(row: Row): InvestmentHistoryPage["trades"][number] {
  const { receipt, side } = row;
  const asset = verifiedAssets.find(asset => asset.mint === row.mint);
  const terms = row.format === "legacy" || row.format === "managed" ||
    canonicalDigest({ reviewId: row.id, payload: row.payload }) === row.review_commitment
    ? row.payload.order?.terms : undefined;
  const decimals = terms?.assetDecimals, scale = terms?.quantityScale;
  const numerator = scaleFactor(scale?.numerator), denominator = scaleFactor(scale?.denominator);
  const shareAmount = (raw: bigint | null) => terms?.assetMint === row.mint && decimals !== undefined && Number.isInteger(decimals) &&
    decimals >= 0 && decimals <= 255 && raw !== null && numerator !== null && denominator !== null
    ? decimalAmount(raw * numerator * BigInt(10) ** BigInt(decimals) / denominator, decimals) : null;
  const quantity = shareAmount(atoms(side === "buy" ? receipt.outputCreditAtoms : receipt.inputDebitAtoms));
  const blockTime = receipt.blockTimeMs;
  return {
    id: row.id, asset: { mint: row.mint, symbol: asset?.symbol ?? null }, side,
    blockTimeMs: typeof blockTime === "number" && Number.isSafeInteger(blockTime) &&
      blockTime > 0 && blockTime <= 8_640_000_000_000_000 ? blockTime : null,
    quantity,
    investment: side === "buy"
      ? historyLeg(receipt, row.signature, receipt.inputDebitAtoms, fee => {
        const scaled = shareAmount(fee);
        return scaled === "0" ? null : scaled;
      })
      : historyLeg(receipt, row.signature, receipt.outputCreditAtoms, fee => decimalAmount(fee, walletNetworks.mainnet.usdcDecimals)),
    ...(row.kind === "investment" && { funding: row.funding_receipt ? {
      ...historyLeg(row.funding_receipt, row.funding_signature, row.funding_receipt.inputDebitAtoms, fee => decimalAmount(fee, 9)),
      solReceived: amount(row.funding_receipt.outputCreditAtoms, 9),
    } : null }),
  };
}

export async function readInvestmentHistory(sql: Sql, owner: { userId: string; wallet: string }, mint: string | null,
  before: ReturnType<typeof parseHistoryCursor>, environment: "gecko-mainnet" | "development" = "gecko-mainnet"):
  Promise<InvestmentHistoryPage> {
  // Journal status is necessary but not sufficient. Prefer the matching
  // append-only receipt; for pre-cutover terminal rows use the frozen snapshot.
  // The immutable seal or snapshot also supplies the leg and its parent ID.
  const rows = await sql<Row[]>`
    WITH evidence AS (
      SELECT i.id, r.format, r.commitment AS review_commitment,
        CASE WHEN r.format = 'legacy' THEN p.original_snapshot #> '{review,payload}' ELSE r.payload END AS payload,
        coalesce(s.projection->'leg', p.original_snapshot #> '{intent,approval,terms,leg}') AS leg,
        coalesce(s.projection->>'direction', p.original_snapshot #>> '{review,payload,order,terms,direction}') AS side,
        s.projection->>'inputMint' AS input_mint, s.projection->>'outputMint' AS output_mint,
        coalesce(f.reconciliation, p.original_snapshot #> '{intent,reconciliation}') AS receipt,
        coalesce(f.signature, p.original_snapshot #>> '{intent,signature}') AS signature
      FROM debro_transactions.intents i
      JOIN debro_transactions.canary_reviews r ON r.id = i.canary_review_id
        AND r.environment = ${environment} AND r.user_id = i.user_id AND r.wallet = i.wallet
      LEFT JOIN debro_transactions.canary_approval_seals s ON r.format = 'current-v2'
        AND s.environment = r.environment AND s.intent_id = i.id AND s.review_id = r.id
        AND s.commitment = r.commitment AND s.commitment = i.payload_hash
        AND s.projection->>'userId' = i.user_id AND s.projection->>'wallet' = i.wallet
        AND s.projection->>'network' = i.network
      LEFT JOIN debro_transactions.canary_legacy_provenance p ON r.format = 'legacy'
        AND p.environment = r.environment AND p.operation_id = i.id
        AND p.original_intent_hash = i.payload_hash AND p.original_review_commitment = r.commitment
        AND p.original_snapshot #>> '{intent,user_id}' = i.user_id
        AND p.original_snapshot #>> '{intent,wallet}' = i.wallet
        AND p.original_snapshot #>> '{intent,network}' = i.network
      LEFT JOIN debro_transactions.canary_finalized_receipts f ON f.environment = r.environment
        AND f.operation_id = i.id AND f.attempt_id = i.attempt_id AND f.signature = i.signature
        AND f.state = 'finalized-success'
      WHERE i.user_id = ${owner.userId} AND i.wallet = ${owner.wallet}
        AND i.network = 'mainnet' AND i.canary_policy IS NOT NULL
        AND i.status = 'finalized' AND i.reservation = 'settled'
        AND (s.intent_id IS NOT NULL OR p.operation_id IS NOT NULL)
        AND (f.operation_id IS NOT NULL OR (
          p.original_snapshot #>> '{intent,status}' = 'finalized'
          AND p.original_snapshot #>> '{intent,attempt_id}' = i.attempt_id::text
        ))
    ), legacy_finalized AS (
      SELECT *, coalesce(leg->>'kind', CASE WHEN format = 'legacy' THEN 'direct' END) AS kind,
        CASE WHEN format = 'legacy' THEN payload #>> '{order,terms,assetMint}'
          WHEN side = 'buy' THEN output_mint ELSE input_mint END AS mint,
        CASE WHEN receipt->>'slot' ~ '^(0|[1-9][0-9]{0,19})$'
          AND (length(receipt->>'slot') < 20 OR receipt->>'slot' <= '18446744073709551615')
          THEN (receipt->>'slot')::numeric ELSE 0 END AS slot
      FROM evidence WHERE receipt->>'kind' = 'finalized-success'
    ), managed_finalized AS (
      SELECT id, 'managed'::text AS format, commitment AS review_commitment,
        jsonb_build_object('order', jsonb_build_object('terms', jsonb_build_object(
          'assetMint', asset_mint, 'assetDecimals', asset_decimals, 'quantityScale', quantity_scale))) AS payload,
        NULL::jsonb AS leg, direction AS side, input_mint, output_mint,
        jsonb_build_object('kind', 'finalized-success', 'slot', execute_result->>'slot',
          'signature', signature, 'inputDebitAtoms', execute_result->>'inputAtoms',
          'outputCreditAtoms', execute_result->>'outputAtoms', 'blockTimeMs', execute_result->'blockTimeMs',
          'userNetworkLamports', execute_result->>'userNetworkLamports',
          'userSetupLamports', execute_result->>'userSetupLamports') AS receipt,
        signature, 'direct'::text AS kind, asset_mint AS mint,
        (execute_result->>'slot')::numeric AS slot
      FROM debro_transactions.jupiter_managed_orders
      WHERE environment = ${environment} AND user_id = ${owner.userId} AND wallet = ${owner.wallet}
        AND status = 'succeeded' AND signature IS NOT NULL
        AND execute_result->>'status' = 'reported-success'
        AND execute_result->>'slot' ~ '^(0|[1-9][0-9]{0,19})$'
        AND (length(execute_result->>'slot') < 20 OR execute_result->>'slot' <= '18446744073709551615')
    ), finalized AS (
      SELECT * FROM legacy_finalized
      UNION ALL
      SELECT * FROM managed_finalized
    ), page AS (
      SELECT * FROM finalized
      WHERE kind IN ('direct', 'investment') AND side IN ('buy', 'sell') AND mint IS NOT NULL
        AND (format = 'legacy' OR CASE WHEN side = 'buy' THEN input_mint ELSE output_mint END = ${walletNetworks.mainnet.usdcMint})
        AND (${mint}::text IS NULL OR mint = ${mint})
        AND (${before?.slot ?? null}::numeric IS NULL OR (slot, id) < (${before?.slot ?? null}::numeric, ${before?.id ?? null}::uuid))
      ORDER BY slot DESC, id DESC
      LIMIT ${pageSize + 1}
    )
    SELECT page.id, page.slot::text AS sort_slot, page.side, page.mint, page.receipt, page.signature,
      page.format, page.review_commitment, page.payload, page.kind,
      funding.receipt AS funding_receipt, funding.signature AS funding_signature
    FROM page
    LEFT JOIN finalized funding ON funding.id::text = page.leg->>'fundingId'
      AND page.kind = 'investment' AND page.side = 'buy' AND funding.kind = 'funding' AND funding.side = 'buy'
      AND funding.slot <= page.slot
      AND funding.receipt->>'slot' = page.leg #>> '{fundingEvidence,slot}'
      AND funding.receipt->>'inputDebitAtoms' = page.leg #>> '{fundingEvidence,debitAtoms}'
      AND funding.receipt->>'outputCreditAtoms' = page.leg #>> '{fundingEvidence,creditLamports}'
    ORDER BY page.slot DESC, page.id DESC
  `;
  const last = rows[pageSize - 1];
  return { network: "mainnet", trades: rows.slice(0, pageSize).map(toTrade),
    nextCursor: rows.length > pageSize ? `${last.sort_slot}.${last.id}` : null };
}
