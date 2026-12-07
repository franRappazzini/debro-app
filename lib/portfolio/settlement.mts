import { walletNetworks } from "./networks.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { decimalAmount, rawAtomsToScaledUi, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import type { finalizedWalletEffects } from "../transactions/jupiter-balance-effects.mts";
import type { Portfolio, PortfolioTokenAccount, Position } from "./holdings.mts";

export type PortfolioSettlement = NonNullable<ReturnType<typeof finalizedWalletEffects>> & { operationId: string; slot: string };
export type SettlementPosition = { position: Position; mint: MintAmountEvidence };

export function settlementPosition(assetId: string, mint: MintAmountEvidence | undefined): SettlementPosition | undefined {
  const asset = verifiedAssets.find(item => item.assetId === assetId);
  if (!asset || !mint || mint.cluster !== "mainnet" || mint.mint !== asset.mint || mint.decimals !== asset.decimals ||
      mint.tokenProgram !== asset.tokenProgram) return undefined;
  return { mint, position: { asset: { id: asset.assetId, issuerId: asset.assetId, ticker: asset.symbol, name: asset.name,
    underlying: "", exchange: null, type: asset.classification === "unknown" ? null : asset.classification,
    logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: asset.underlyingIsin, description: "",
    mint: asset.mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram, verification: "verified", halted: false },
    rawAmount: "0", decimals: asset.decimals, baseAmount: "0", uiAmount: "0", multiplier: mint.multiplier, scaled: mint.scaled,
    accounts: 0, quantityValidUntil: mint.validUntil, multiplierChangeAt: mint.nextMultiplierAt } };
}

/** Apply only evidence that joins exactly to the same-wallet RPC snapshot. */
export function applyPortfolioSettlement(snapshot: Portfolio, effect: PortfolioSettlement, now: number,
  newPosition?: SettlementPosition): Portfolio | null {
  try {
    if (snapshot.cluster !== "mainnet" || snapshot.fundsStatus !== "fresh" || snapshot.positionsStatus !== "fresh" ||
        snapshot.walletCount !== 1 || snapshot.walletBalances?.length !== 1 || snapshot.walletBalances[0].address !== effect.wallet ||
        !snapshot.associatedWallets?.includes(effect.wallet) || !snapshot.tokenAccounts || !snapshot.observationSlots ||
        !effect.operationId || !/^(0|[1-9]\d{0,19})$/u.test(effect.slot)) return null;
    if (snapshot.appliedSettlements?.includes(effect.operationId)) return snapshot;
    const slot = BigInt(effect.slot), slots = snapshot.observationSlots;
    const parse = (value: string | undefined) => {
      if (value === undefined || !/^(0|[1-9]\d{0,19})$/u.test(value)) throw new Error("invalid-amount");
      return BigInt(value);
    };
    if (snapshot.settlementFloor !== undefined && parse(snapshot.settlementFloor) > slot) return null;
    const balance = { ...snapshot.walletBalances[0] };
    let solLamports = snapshot.solLamports;
    if (parse(slots.sol) < slot) {
      if (parse(balance.solLamports) !== parse(effect.sol.before) || parse(solLamports) !== parse(effect.sol.before)) return null;
      solLamports = parse(effect.sol.after).toString();
      balance.solLamports = solLamports;
    }
    const accounts = snapshot.tokenAccounts.map(account => ({ ...account }));
    const positions = [...snapshot.positions];
    const relevantMints = new Set([walletNetworks.mainnet.usdcMint, ...verifiedAssets.map(asset => asset.mint)]);
    const changedMints = new Set<string>();
    const seen = new Set<string>();
    for (const change of effect.tokens) {
      if (seen.has(change.address)) return null;
      seen.add(change.address);
      const identity = change.before ?? change.after;
      if (!identity || identity.owner !== effect.wallet) return null;
      if (!relevantMints.has(identity.mint)) continue;
      const verified = verifiedAssets.find(asset => asset.mint === identity.mint);
      if (identity.mint === walletNetworks.mainnet.usdcMint
        ? identity.program !== walletNetworks.mainnet.usdcProgram || identity.decimals !== walletNetworks.mainnet.usdcDecimals
        : !verified || identity.program !== verified.tokenProgram || identity.decimals !== verified.decimals) return null;
      const observed = parse(slots.tokenPrograms[identity.program]);
      if (observed >= slot) continue;
      const index = accounts.findIndex(account => account.address === change.address);
      const before = change.before, after = change.after;
      const previous = index < 0 ? undefined : accounts[index];
      const equal = (account: PortfolioTokenAccount, token: NonNullable<typeof before>) => account.owner === token.owner &&
        account.mint === token.mint && account.program === token.program && account.decimals === token.decimals && parse(account.atoms) === parse(token.atoms);
      if (before ? !previous || !equal(previous, before) : previous !== undefined) return null;
      if (after && (after.owner !== identity.owner || after.mint !== identity.mint || after.program !== identity.program ||
          after.decimals !== identity.decimals)) return null;
      if (after) {
        // The transaction metadata does not record the token account's frozen state.
        // A newly created USDC account needs an RPC read before its spendable total can be shown.
        if (!previous && identity.mint === walletNetworks.mainnet.usdcMint) return null;
        const updated: PortfolioTokenAccount = { address: change.address, ...after, atoms: parse(after.atoms).toString(), state: previous?.state ?? "unknown" };
        if (index < 0) accounts.push(updated); else accounts[index] = updated;
      } else if (index >= 0) accounts.splice(index, 1);
      changedMints.add(identity.mint);
    }
    const total = (rows: PortfolioTokenAccount[], mint: string) => rows.filter(row => row.owner === effect.wallet && row.mint === mint)
      .reduce((sum, row) => sum + parse(row.atoms), BigInt(0));
    const usdc = walletNetworks.mainnet.usdcMint;
    let usdcTotalAtoms = snapshot.usdcTotalAtoms, usdcAvailableAtoms = snapshot.usdcAvailableAtoms;
    if (changedMints.has(usdc)) {
      const old = snapshot.tokenAccounts.filter(account => account.mint === usdc && account.owner === effect.wallet);
      const current = accounts.filter(account => account.mint === usdc && account.owner === effect.wallet);
      if ([...old, ...current].some(account => account.state === "unknown")) return null;
      const available = (rows: PortfolioTokenAccount[]) => rows.filter(row => row.state === "initialized").reduce((sum, row) => sum + parse(row.atoms), BigInt(0));
      if (total(old, usdc) !== parse(snapshot.usdcTotalAtoms) || total(old, usdc) !== parse(balance.usdcTotalAtoms) ||
          available(old) !== parse(snapshot.usdcAvailableAtoms) || available(old) !== parse(balance.usdcAvailableAtoms)) return null;
      usdcTotalAtoms = total(current, usdc).toString(); usdcAvailableAtoms = available(current).toString();
      balance.usdcTotalAtoms = usdcTotalAtoms; balance.usdcAvailableAtoms = usdcAvailableAtoms;
    }
    for (const mint of changedMints) {
      if (mint === usdc) continue;
      const index = positions.findIndex(position => position.asset.mint === mint);
      const old = index < 0 ? undefined : positions[index];
      if (old && total(snapshot.tokenAccounts, mint) !== parse(old.rawAmount)) return null;
      if (!old && total(snapshot.tokenAccounts, mint) !== BigInt(0)) return null;
      const raw = total(accounts, mint);
      if (raw === BigInt(0)) { if (index >= 0) positions.splice(index, 1); continue; }
      const base = old ?? (newPosition?.position.asset.mint === mint ? newPosition.position : undefined);
      if (!base || !base.asset.tokenProgram || base.asset.decimals !== base.decimals) return null;
      const verified = verifiedAssets.find(asset => asset.mint === mint);
      if (!verified || base.asset.id !== verified.assetId || base.asset.tokenProgram !== verified.tokenProgram ||
          base.decimals !== verified.decimals || base.asset.verification !== "verified") return null;
      const evidence: MintAmountEvidence = old ? { cluster: "mainnet", mint, decimals: old.decimals, tokenProgram: old.asset.tokenProgram!,
        multiplier: old.multiplier, scaled: old.scaled, validUntil: old.quantityValidUntil ?? 0,
        clock: { slot: BigInt(0), unixTimestamp: BigInt(0), observedAt: now, validUntil: old.quantityValidUntil ?? 0 } } : newPosition!.mint;
      if (evidence.cluster !== "mainnet" || evidence.mint !== mint || evidence.decimals !== base.decimals ||
          evidence.tokenProgram !== base.asset.tokenProgram || (base.multiplierChangeAt !== undefined && now >= base.multiplierChangeAt)) return null;
      const result = { ...base, rawAmount: raw.toString(), baseAmount: decimalAmount(raw, base.decimals),
        uiAmount: rawAtomsToScaledUi(raw.toString(), evidence, now), accounts: accounts.filter(account => account.mint === mint && account.owner === effect.wallet).length,
        indicativeValueUsd: null };
      if (index < 0) positions.push(result); else positions[index] = result;
    }
    const floor = snapshot.settlementFloor === undefined ? slot : [parse(snapshot.settlementFloor), slot].reduce((a, b) => a > b ? a : b);
    return { ...snapshot, solLamports, walletBalances: [balance], usdcTotalAtoms, usdcAvailableAtoms, positions, tokenAccounts: accounts,
      settlementFloor: floor.toString(), appliedSettlements: [...(snapshot.appliedSettlements ?? []), effect.operationId] };
  } catch { return null; }
}
