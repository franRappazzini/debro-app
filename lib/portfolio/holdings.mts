import { address, createSolanaRpc, getAddressEncoder, getProgramDerivedAddress, isAddress, type Slot } from "@solana/kit";
import { object, parseMint, tokenPrograms, type Asset, type Catalog } from "../xstocks/catalog.mts";
import { clockAddress, decimalAmount, rawAtomsToScaledUi, readMintAmountEvidence, readMintClock, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import type { BalanceEvidence } from "../transactions/investment-preview.mts";
import { activeWalletNetwork, assertRpcNetwork, type WalletNetworkConfig } from "./networks.mts";

export type Position = { asset: Asset; rawAmount: string; decimals: number; baseAmount: string; uiAmount: string; multiplier: number; scaled: boolean; accounts: number; quantityValidUntil?: number; multiplierChangeAt?: number; indicativePriceUsd?: number | null; indicativeValueUsd?: number | null };
type WireBalanceEvidence = Omit<BalanceEvidence, "mintEvidence"> & {
  mintEvidence?: Omit<NonNullable<BalanceEvidence["mintEvidence"]>, "clock"> & {
    clock: Omit<NonNullable<BalanceEvidence["mintEvidence"]>["clock"], "slot" | "unixTimestamp"> & { slot: string; unixTimestamp: string };
  };
};
export type InvestmentBalances = { assetId: string; planningAvailable: boolean; confirmationAvailable?: boolean; buy: WireBalanceEvidence; sell: WireBalanceEvidence };
export type PortfolioTokenAccount = { address: string; owner: string; mint: string; program: string; decimals: number; atoms: string; state: "initialized" | "frozen" | "unknown"; isAta?: boolean };
export type JupiterPortfolioValue = { atoms: string; multiplier: number; priceUsd: string | null; valueUsd: string; validUntil: number };
export type Portfolio = { jupiterValuations?: Record<string, JupiterPortfolioValue>; scopeMint?: string; observationSlots?: { sol: string; tokenPrograms: Record<string, string> }; tokenAccounts?: PortfolioTokenAccount[]; settlementFloor?: string; appliedSettlements?: string[]; pendingSettlements?: string[]; focusedSlots?: { sol: string; mints: Record<string, string> }; cluster: "devnet" | "mainnet"; walletCount: number; positions: Position[]; fetchedAt: number; indexedAt?: number | null; status: "fresh"; positionsStatus?: "fresh" | "stale" | "unavailable"; positionsFetchedAt?: number; fundsFetchedAt?: number; fundsIndexedAt?: number | null; fundsStatus?: "fresh" | "stale" | "unavailable" | "disabled"; associatedWallets?: string[]; associationVerifiedAt?: number; solLamports?: string; walletBalances?: { address: string; solLamports: string; usdcTotalAtoms: string; usdcAvailableAtoms: string }[]; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
type PortfolioRpc = Pick<ReturnType<typeof createSolanaRpc>,
  "getGenesisHash" | "getBalance" | "getAccountInfo" | "getTokenAccountsByOwner" | "getMultipleAccounts">;
export function createPortfolioReader(rpc: PortfolioRpc = createSolanaRpc(activeWalletNetwork.rpcUrl), network: WalletNetworkConfig = activeWalletNetwork) {
  return async (wallets: readonly string[], catalog: (Pick<Catalog, "status" | "assets"> & { cluster: "devnet" | "mainnet" }) | null, minSlot?: bigint, scopeMint?: string,
    { abortSignal, onMintEvidence }: { abortSignal?: AbortSignal; onMintEvidence?: (evidence: MintAmountEvidence) => void } = {},
  ): Promise<Portfolio> => {
    const unique = [...new Set(wallets)];
    if (unique.some(wallet => !isAddress(wallet))) throw new Error("Invalid wallets");
    if (unique.length === 0) return { cluster: network.cluster, walletCount: 0, positions: [], walletBalances: [], fetchedAt: Date.now(), status: "fresh" };
    let catalogAvailable = catalog?.status === "fresh" && String(catalog.cluster) === network.cluster;
    // Each bounded RPC call gets its own deadline, so a user's number of
    // associated wallets does not become an implicit portfolio deadline.
    const signal = () => {
      const deadline = AbortSignal.timeout(20_000);
      return abortSignal ? AbortSignal.any([abortSignal, deadline]) : deadline;
    };
    await assertRpcNetwork(rpc, network, signal());
    let solLamports = BigInt(0);
    let solSlot: bigint | undefined;
    const programSlots = new Map<string, bigint>();
    const slot = (value: unknown) => { if (typeof value !== "bigint" || value < BigInt(0) || (minSlot !== undefined && value < minSlot)) throw new Error("Invalid RPC context slot"); return value; };
    const minimum = minSlot === undefined ? {} : { minContextSlot: minSlot as Slot };
    // ATA derivation is local and cached per verified owner/mint/program, so
    // the Explorer label never triggers another RPC read or crosses a wallet.
    const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
    const ataAddresses = new Map<string, string>();
    const isAtaAccount = async (owner: string, mint: string, program: string, account: string) => {
      const key = `${owner}:${mint}:${program}`;
      let ata = ataAddresses.get(key);
      if (ata === undefined) {
        [ata] = await getProgramDerivedAddress({ programAddress: address(ataProgram), seeds: [
          getAddressEncoder().encode(address(owner)), getAddressEncoder().encode(address(program)), getAddressEncoder().encode(address(mint)),
        ] });
        ataAddresses.set(key, ata);
      }
      return account === ata;
    };
    const walletBalances = new Map(unique.map(address => [address, { address, solLamports: "0", usdcTotalAtoms: "0", usdcAvailableAtoms: "0" }]));
    for (const wallet of unique) {
      const balance = await rpc.getBalance(address(wallet), { commitment: "finalized", ...minimum }).send({ abortSignal: signal() });
      if (typeof balance.value !== "bigint" || balance.value < BigInt(0) || balance.value > BigInt("18446744073709551615")) throw new Error("Invalid SOL balance");
      const observed = slot(balance.context.slot);
      solSlot = solSlot === undefined || observed < solSlot ? observed : solSlot;
      solLamports += balance.value;
      walletBalances.get(wallet)!.solLamports = balance.value.toString();
    }
    const usdcResponse = await rpc.getAccountInfo(address(network.usdcMint), { encoding: "jsonParsed", commitment: "finalized", ...minimum }).send({ abortSignal: signal() });
    if (minSlot !== undefined) slot(usdcResponse.context.slot);
    const usdcMint = parseMint(usdcResponse.value);
    if (!usdcMint || usdcMint.tokenProgram !== network.usdcProgram || usdcMint.decimals !== network.usdcDecimals) throw new Error("Invalid USDC mint");
    let usdcTotalAtoms = BigInt(0), usdcAvailableAtoms = BigInt(0);
    const assets = new Map<string, Asset>();
    for (const asset of catalogAvailable ? catalog!.assets : []) if (asset.verification === "verified" && asset.mint) {
      if (assets.has(asset.mint)) { catalogAvailable = false; continue; }
      assets.set(asset.mint, asset);
    }
    const scopedAsset = scopeMint === undefined ? undefined : assets.get(scopeMint);
    if (scopeMint !== undefined && (unique.length !== 1 || !scopedAsset || !scopedAsset.tokenProgram || scopeMint === network.usdcMint)) throw new Error("Invalid portfolio scope");
    const filters = scopedAsset ? [{ program: network.usdcProgram, mint: network.usdcMint },
      { program: scopedAsset.tokenProgram!, mint: scopeMint! }] : tokenPrograms.map(program => ({ program, mint: undefined }));
    const seen = new Map<string, string>();
    const tokenAccounts: PortfolioTokenAccount[] = [];
    const amounts = new Map<string, { raw: bigint; accounts: number }>();
    // Sequential, bounded calls avoid wallet fan-out against public Devnet RPC.
    for (const wallet of unique) for (const { program, mint: filterMint } of filters) {
      let response;
      try { response = await rpc.getTokenAccountsByOwner(address(wallet), filterMint ? { mint: address(filterMint) } : { programId: address(program) }, { encoding: "jsonParsed", commitment: "finalized", ...minimum }).send({ abortSignal: signal() }); }
      catch (error) { if (program === tokenPrograms[1]) { catalogAvailable = false; continue; } throw error; }
      try {
      const observed = slot(response.context.slot);
      const priorSlot = programSlots.get(program);
      programSlots.set(program, priorSlot === undefined || observed < priorSlot ? observed : priorSlot);
      if (!Array.isArray(response.value) || response.value.length > 2_000) throw new Error("Account limit exceeded");
      for (const value of response.value) {
        const entry = object(value), account = object(entry.account), data = object(account.data), parsed = object(data.parsed), info = object(parsed.info);
        const space = Number(data.space);
        if (typeof entry.pubkey !== "string" || !isAddress(entry.pubkey) || account.owner !== program || account.executable !== false ||
          data.program !== (program === tokenPrograms[0] ? "spl-token" : "spl-token-2022") || parsed.type !== "account" || info.owner !== wallet ||
          !Number.isSafeInteger(space) || space < 165 || (program === tokenPrograms[0] && space !== 165) ||
          !["initialized", "frozen"].includes(String(info.state)) || typeof info.mint !== "string" || !isAddress(info.mint) ||
          (filterMint !== undefined && info.mint !== filterMint)) throw new Error("Invalid token account");
        const token = object(info.tokenAmount);
        if (typeof token.amount !== "string" || !/^\d{1,20}$/u.test(token.amount) || BigInt(token.amount) > BigInt("18446744073709551615")) throw new Error("Invalid raw amount");
        const signature = JSON.stringify([wallet, program, info.mint, info.state, token.amount, token.decimals]);
        const previous = seen.get(entry.pubkey);
        if (previous && previous !== signature) throw new Error("Conflicting account");
        if (previous) continue;
        seen.set(entry.pubkey, signature);
        if (info.mint === network.usdcMint) {
          if (program !== network.usdcProgram || token.decimals !== network.usdcDecimals || info.extensions !== undefined) throw new Error("Invalid USDC account");
          tokenAccounts.push({ address: entry.pubkey, owner: wallet, mint: info.mint, program, decimals: network.usdcDecimals,
            atoms: token.amount, state: info.state as "initialized" | "frozen",
            isAta: await isAtaAccount(wallet, info.mint, program, entry.pubkey) });
          const value = BigInt(token.amount), balance = walletBalances.get(wallet)!;
          usdcTotalAtoms += value; balance.usdcTotalAtoms = (BigInt(balance.usdcTotalAtoms) + value).toString();
          if (info.state === "initialized") { usdcAvailableAtoms += value; balance.usdcAvailableAtoms = (BigInt(balance.usdcAvailableAtoms) + value).toString(); }
          continue;
        }
        const asset = assets.get(info.mint);
        if (!asset) continue;
        if (asset.tokenProgram !== program || asset.decimals !== token.decimals) { catalogAvailable = false; continue; }
        tokenAccounts.push({ address: entry.pubkey, owner: wallet, mint: info.mint, program, decimals: asset.decimals!,
          atoms: token.amount, state: info.state as "initialized" | "frozen",
          isAta: await isAtaAccount(wallet, info.mint, program, entry.pubkey) });
        const amount = amounts.get(info.mint) ?? { raw: BigInt(0), accounts: 0 };
        amount.raw += BigInt(token.amount); amount.accounts++;
        amounts.set(info.mint, amount);
      }
      } catch (error) { if (program === tokenPrograms[1]) { catalogAvailable = false; continue; } throw error; }
    }
    const held = [...amounts].filter(([, amount]) => amount.raw > BigInt(0));
    if (held.length > 500) catalogAvailable = false;
    const positions: Position[] = [];
    try {
    for (let offset = 0; catalogAvailable && offset < held.length; offset += 99) {
      const batch = held.slice(offset, offset + 99);
      // Mint config and Clock are read from the same bank, including scheduled multiplier changes.
      const response = await rpc.getMultipleAccounts([...batch.map(([mint]) => address(mint)), address(clockAddress)], { encoding: "jsonParsed", commitment: "finalized", ...minimum }).send({ abortSignal: signal() });
      slot(response.context.slot);
      if (response.value.length !== batch.length + 1) throw new Error("Incomplete mints");
      const observedAt = Date.now();
      const clock = readMintClock(response.value[batch.length], response.context.slot, observedAt);
      for (let index = 0; index < batch.length; index++) {
        const [mint, amount] = batch[index], asset = assets.get(mint)!;
        if (asset.decimals === null || asset.tokenProgram === null) throw new Error("Mint mismatch");
        const evidence = readMintAmountEvidence(response.value[index], {
          cluster: network.cluster, mint, decimals: asset.decimals, tokenProgram: asset.tokenProgram,
        }, clock);
        onMintEvidence?.(evidence);
        const rawAmount = amount.raw.toString();
        positions.push({ asset, rawAmount, decimals: evidence.decimals, baseAmount: decimalAmount(amount.raw, evidence.decimals),
          uiAmount: rawAtomsToScaledUi(rawAmount, evidence, Date.now()), multiplier: evidence.multiplier,
          scaled: evidence.scaled, accounts: amount.accounts, quantityValidUntil: evidence.validUntil, multiplierChangeAt: evidence.nextMultiplierAt });
      }
    }
    } catch { catalogAvailable = false; }
    abortSignal?.throwIfAborted();
    if (!catalogAvailable) positions.length = 0;
    return { ...(scopeMint === undefined ? {} : { scopeMint }), cluster: network.cluster, walletCount: unique.length, positions, fetchedAt: Date.now(), status: "fresh", fundsStatus: "fresh", observationSlots: { sol: String(solSlot), tokenPrograms: Object.fromEntries([...programSlots].map(([program, observed]) => [program, String(observed)])) }, tokenAccounts, positionsStatus: catalogAvailable ? "fresh" : "unavailable", solLamports: solLamports.toString(), walletBalances: [...walletBalances.values()], usdcTotalAtoms: usdcTotalAtoms.toString(), usdcAvailableAtoms: usdcAvailableAtoms.toString() };
  };
}
