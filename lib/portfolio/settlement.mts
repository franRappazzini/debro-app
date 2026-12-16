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
    const maxSlot = (a: bigint, b: bigint) => a > b ? a : b;
    if (maxSlot(parse(slots.sol), parse(snapshot.focusedSlots?.sol ?? "0")) < slot) {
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
      const observed = maxSlot(parse(slots.tokenPrograms[identity.program]), parse(snapshot.focusedSlots?.mints[identity.mint] ?? "0"));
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
        const updated: PortfolioTokenAccount = { address: change.address, ...after, atoms: parse(after.atoms).toString(), state: previous?.state ?? "unknown",
          // The address is unchanged, so a previously derived ATA identity still applies; a new account stays unknown.
          ...(previous?.isAta === undefined ? {} : { isAta: previous.isAta }) };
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

/** Merge only the requested mint, USDC and SOL; unrelated holdings retain their original RPC evidence. */
export function mergeScopedSettlement(snapshot: Portfolio, next: Portfolio, wallet: string, operationId: string, mint: string): Portfolio | null {
  try {
    const asset = verifiedAssets.find(item => item.mint === mint);
    const oldSlots = snapshot.observationSlots, slots = next.observationSlots;
    const oldBalance = snapshot.walletBalances?.[0], balance = next.walletBalances?.[0];
    if (!asset || snapshot.cluster !== "mainnet" || next.cluster !== "mainnet" || next.scopeMint !== mint ||
        snapshot.walletCount !== 1 || next.walletCount !== 1 || snapshot.walletBalances?.length !== 1 || next.walletBalances?.length !== 1 ||
        oldBalance?.address !== wallet || balance?.address !== wallet || !snapshot.tokenAccounts || !next.tokenAccounts || !oldSlots || !slots ||
        next.fundsStatus !== "fresh" || next.positionsStatus !== "fresh" || !snapshot.pendingSettlements?.includes(operationId) ||
        !snapshot.associatedWallets || !next.associatedWallets || snapshot.associatedWallets.length !== next.associatedWallets.length ||
        !snapshot.associatedWallets.every(item => next.associatedWallets!.includes(item)) || !next.associatedWallets.includes(wallet) ||
        next.positions.some(position => position.asset.mint !== mint) || next.positions.length > 1 ||
        next.tokenAccounts.some(account => account.owner !== wallet || ![mint, walletNetworks.mainnet.usdcMint].includes(account.mint))) return null;
    const readSlot = (value: string | undefined) => {
      if (value === undefined || !/^(0|[1-9]\d{0,19})$/u.test(value)) throw new Error("invalid-slot");
      return BigInt(value);
    };
    const floor = readSlot(snapshot.settlementFloor), solSlot = readSlot(slots.sol);
    const assetSlot = readSlot(slots.tokenPrograms[asset.tokenProgram]);
    const usdc = walletNetworks.mainnet.usdcMint, usdcSlot = readSlot(slots.tokenPrograms[walletNetworks.mainnet.usdcProgram]);
    if (solSlot < floor || assetSlot < floor || usdcSlot < floor) return null;
    const seen = new Set<string>();
    let shares = BigInt(0), cash = BigInt(0), available = BigInt(0);
    for (const account of next.tokenAccounts) {
      if (seen.has(account.address) || !["initialized", "frozen"].includes(account.state)) return null;
      seen.add(account.address);
      const atoms = readSlot(account.atoms);
      if (account.mint === mint) {
        if (account.program !== asset.tokenProgram || account.decimals !== asset.decimals) return null;
        shares += atoms;
      } else {
        if (account.program !== walletNetworks.mainnet.usdcProgram || account.decimals !== walletNetworks.mainnet.usdcDecimals) return null;
        cash += atoms; if (account.state === "initialized") available += atoms;
      }
    }
    if (readSlot(next.solLamports) !== readSlot(balance.solLamports) || cash !== readSlot(next.usdcTotalAtoms) ||
        cash !== readSlot(balance.usdcTotalAtoms) || available !== readSlot(next.usdcAvailableAtoms) ||
        available !== readSlot(balance.usdcAvailableAtoms) || (shares === BigInt(0) ? next.positions.length !== 0 :
          next.positions.length !== 1 || next.positions[0].asset.id !== asset.assetId ||
          next.positions[0].asset.verification !== "verified" || readSlot(next.positions[0].rawAmount) !== shares)) return null;
    const previousSol = readSlot(snapshot.focusedSlots?.sol ?? oldSlots.sol);
    const previousAsset = readSlot(snapshot.focusedSlots?.mints[mint] ?? oldSlots.tokenPrograms[asset.tokenProgram]);
    const previousUsdc = readSlot(snapshot.focusedSlots?.mints[usdc] ?? oldSlots.tokenPrograms[walletNetworks.mainnet.usdcProgram]);
    const useSol = solSlot >= previousSol, useAsset = assetSlot >= previousAsset, useUsdc = usdcSlot >= previousUsdc;
    const replaceMints = new Set([...(useAsset ? [mint] : []), ...(useUsdc ? [usdc] : [])]);
    const pending = snapshot.pendingSettlements.filter(id => id !== operationId);
    const jupiterValuations = useAsset && snapshot.jupiterValuations && next.jupiterValuations
      ? { ...snapshot.jupiterValuations } : undefined;
    if (jupiterValuations) {
      const valuation = next.jupiterValuations?.[mint];
      if (valuation) jupiterValuations[mint] = valuation;
      else delete jupiterValuations[mint];
    }
    return { ...snapshot, ...(jupiterValuations && { jupiterValuations }),
      associatedWallets: next.associatedWallets, associationVerifiedAt: next.associationVerifiedAt,
      solLamports: useSol ? next.solLamports : snapshot.solLamports,
      usdcTotalAtoms: useUsdc ? next.usdcTotalAtoms : snapshot.usdcTotalAtoms,
      usdcAvailableAtoms: useUsdc ? next.usdcAvailableAtoms : snapshot.usdcAvailableAtoms,
      walletBalances: [{ ...oldBalance,
        ...(useSol ? { solLamports: balance.solLamports } : {}),
        ...(useUsdc ? { usdcTotalAtoms: balance.usdcTotalAtoms, usdcAvailableAtoms: balance.usdcAvailableAtoms } : {}) }],
      positions: useAsset ? [...snapshot.positions.filter(position => position.asset.mint !== mint), ...next.positions] : snapshot.positions,
      tokenAccounts: [...snapshot.tokenAccounts.filter(account => !replaceMints.has(account.mint)),
        ...next.tokenAccounts.filter(account => replaceMints.has(account.mint))],
      focusedSlots: { sol: (useSol ? solSlot : previousSol).toString(), mints: { ...snapshot.focusedSlots?.mints,
        [mint]: (useAsset ? assetSlot : previousAsset).toString(), [usdc]: (useUsdc ? usdcSlot : previousUsdc).toString() } },
      positionsFetchedAt: snapshot.positionsFetchedAt ?? snapshot.fetchedAt,
      fundsFetchedAt: useSol && useUsdc ? next.fetchedAt : snapshot.fundsFetchedAt ?? snapshot.fetchedAt,
      positionsStatus: pending.length ? "stale" : "fresh", fundsStatus: pending.length ? "stale" : "fresh",
      pendingSettlements: pending, appliedSettlements: [...new Set([...(snapshot.appliedSettlements ?? []), operationId])] };
  } catch { return null; }
}
