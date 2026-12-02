import { address, createSolanaRpc, isAddress } from "@solana/kit";
import { object, parseMint, tokenPrograms, type Asset, type Catalog } from "../xstocks/catalog.mts";
import { activeWalletNetwork, type WalletNetworkConfig } from "./networks.mts";

export type Position = { asset: Asset; rawAmount: string; decimals: number; baseAmount: string; uiAmount: string; multiplier: number; scaled: boolean; accounts: number };
export type Portfolio = { cluster: "devnet" | "mainnet"; walletCount: number; positions: Position[]; fetchedAt: number; status: "fresh"; positionsStatus?: "fresh" | "unavailable"; fundsStatus?: "fresh" | "unavailable"; associatedWallets?: string[]; solLamports?: string; walletBalances?: { address: string; solLamports: string; usdcTotalAtoms: string; usdcAvailableAtoms: string }[]; usdcTotalAtoms?: string; usdcAvailableAtoms?: string };
const clockAddress = "SysvarC1ock11111111111111111111111111111111";
export function decimalAmount(raw: bigint, decimals: number): string {
  const digits = raw.toString().padStart(decimals + 1, "0");
  return decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/u, "") : digits;
}
// Display-only convention matching the official JavaScript helper: f64 conversion
// and truncation. The Rust on-chain formatting path can differ. Raw/base amounts
// remain exact strings even above Number.MAX_SAFE_INTEGER. Never use UI for transfers.
export function scaledAmount(raw: bigint, decimals: number, multiplier: number): string {
  const amount = Math.trunc(Number(raw) * multiplier) / 10 ** decimals;
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid scaled amount");
  // toFixed supports at most 100 decimals; preserve scientific notation otherwise
  // by expanding its decimal representation (no loss beyond protocol f64 semantics).
  if (decimals <= 100 && amount < 1e21) return amount.toFixed(decimals).replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "");
  const [coefficient, exponent = "0"] = amount.toString().split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  const digits = whole + fraction, point = whole.length + Number(exponent);
  return point <= 0 ? `0.${"0".repeat(-point)}${digits}` : point >= digits.length ? digits + "0".repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`;
}
export function mintMultiplier(value: unknown, chainTime: bigint) {
  if (!parseMint(value)) throw new Error("Invalid mint");
  const info = object(object(object(object(value).data).parsed).info);
  if (info.extensions === undefined) return { multiplier: 1, scaled: false };
  if (!Array.isArray(info.extensions) || info.extensions.length > 100) throw new Error("Invalid extensions");
  const extensions = info.extensions.map(object);
  if (extensions.some(e => e.extension === "interestBearingConfig")) throw new Error("Unsupported balance unit");
  const configs = extensions.filter(e => e.extension === "scaledUiAmountConfig");
  if (!configs.length) return { multiplier: 1, scaled: false };
  if (configs.length !== 1 || object(value).owner !== tokenPrograms[1]) throw new Error("Invalid scaling");
  const state = object(configs[0].state);
  const timestamp = state.newMultiplierEffectiveTimestamp;
  if (!((typeof timestamp === "string" && /^-?\d{1,20}$/u.test(timestamp)) || typeof timestamp === "bigint" || typeof timestamp === "number" && Number.isSafeInteger(timestamp))) throw new Error("Invalid multiplier timestamp");
  const multipliers = [state.multiplier, state.newMultiplier].map(value => {
    // Solana jsonParsed serializes PodF64 multipliers as strings.
    if (!(typeof value === "number" || typeof value === "string" && value.length <= 32 && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value))) throw new Error("Invalid multiplier");
    const number = Number(value);
    if (!Number.isFinite(number) || number < 2.2250738585072014e-308) throw new Error("Invalid multiplier");
    return number;
  });
  return { multiplier: multipliers[chainTime >= BigInt(timestamp) ? 1 : 0], scaled: true };
}

export function createPortfolioReader(rpc = createSolanaRpc(activeWalletNetwork.rpcUrl), network: WalletNetworkConfig = activeWalletNetwork) {
  return async (wallets: readonly string[], catalog: Catalog | null): Promise<Portfolio> => {
    const unique = [...new Set(wallets)];
    if (unique.length > 10 || unique.some(wallet => !isAddress(wallet))) throw new Error("Invalid wallets");
    if (unique.length === 0) return { cluster: network.cluster, walletCount: 0, positions: [], walletBalances: [], fetchedAt: Date.now(), status: "fresh" };
    let catalogAvailable = catalog?.status === "fresh" && String(catalog.cluster) === network.cluster;
    const abortSignal = AbortSignal.timeout(20_000);
    if (await rpc.getGenesisHash().send({ abortSignal }) !== network.genesis) throw new Error("Wrong cluster");
    let solLamports = BigInt(0);
    const walletBalances = new Map(unique.map(address => [address, { address, solLamports: "0", usdcTotalAtoms: "0", usdcAvailableAtoms: "0" }]));
    for (const wallet of unique) {
      const balance = await rpc.getBalance(address(wallet), { commitment: "finalized" }).send({ abortSignal });
      if (typeof balance.value !== "bigint" || balance.value < BigInt(0) || balance.value > BigInt("18446744073709551615")) throw new Error("Invalid SOL balance");
      solLamports += balance.value;
      walletBalances.get(wallet)!.solLamports = balance.value.toString();
    }
    const usdcResponse = await rpc.getAccountInfo(address(network.usdcMint), { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal });
    const usdcMint = parseMint(usdcResponse.value);
    if (!usdcMint || usdcMint.tokenProgram !== network.usdcProgram || usdcMint.decimals !== network.usdcDecimals) throw new Error("Invalid USDC mint");
    let usdcTotalAtoms = BigInt(0), usdcAvailableAtoms = BigInt(0);
    const assets = new Map<string, Asset>();
    for (const asset of catalogAvailable ? catalog!.assets : []) if (asset.verification === "verified" && asset.mint) {
      if (assets.has(asset.mint)) { catalogAvailable = false; continue; }
      assets.set(asset.mint, asset);
    }
    const seen = new Map<string, string>();
    const amounts = new Map<string, { raw: bigint; accounts: number }>();
    // Sequential, bounded calls avoid wallet fan-out against public Devnet RPC.
    for (const wallet of unique) for (const program of tokenPrograms) {
      let response;
      try { response = await rpc.getTokenAccountsByOwner(address(wallet), { programId: address(program) }, { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal }); }
      catch (error) { if (program === tokenPrograms[1]) { catalogAvailable = false; continue; } throw error; }
      try {
      if (!Array.isArray(response.value) || response.value.length > 2_000) throw new Error("Account limit exceeded");
      for (const value of response.value) {
        const entry = object(value), account = object(entry.account), data = object(account.data), parsed = object(data.parsed), info = object(parsed.info);
        const space = Number(data.space);
        if (typeof entry.pubkey !== "string" || !isAddress(entry.pubkey) || account.owner !== program || account.executable !== false ||
          data.program !== (program === tokenPrograms[0] ? "spl-token" : "spl-token-2022") || parsed.type !== "account" || info.owner !== wallet ||
          !Number.isSafeInteger(space) || space < 165 || (program === tokenPrograms[0] && space !== 165) ||
          !["initialized", "frozen"].includes(String(info.state)) || typeof info.mint !== "string" || !isAddress(info.mint)) throw new Error("Invalid token account");
        const token = object(info.tokenAmount);
        if (typeof token.amount !== "string" || !/^\d{1,20}$/u.test(token.amount) || BigInt(token.amount) > BigInt("18446744073709551615")) throw new Error("Invalid raw amount");
        const signature = JSON.stringify([wallet, program, info.mint, info.state, token.amount, token.decimals]);
        const previous = seen.get(entry.pubkey);
        if (previous && previous !== signature) throw new Error("Conflicting account");
        if (previous) continue;
        seen.set(entry.pubkey, signature);
        if (info.mint === network.usdcMint) {
          if (program !== network.usdcProgram || token.decimals !== network.usdcDecimals || info.extensions !== undefined) throw new Error("Invalid USDC account");
          const value = BigInt(token.amount), balance = walletBalances.get(wallet)!;
          usdcTotalAtoms += value; balance.usdcTotalAtoms = (BigInt(balance.usdcTotalAtoms) + value).toString();
          if (info.state === "initialized") { usdcAvailableAtoms += value; balance.usdcAvailableAtoms = (BigInt(balance.usdcAvailableAtoms) + value).toString(); }
          continue;
        }
        const asset = assets.get(info.mint);
        if (!asset) continue;
        if (asset.tokenProgram !== program || asset.decimals !== token.decimals) { catalogAvailable = false; continue; }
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
      const response = await rpc.getMultipleAccounts([...batch.map(([mint]) => address(mint)), address(clockAddress)], { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal });
      if (response.value.length !== batch.length + 1) throw new Error("Incomplete mints");
      const clock = object(response.value[batch.length]);
      const parsed = object(object(clock.data).parsed);
      if (clock.owner !== "Sysvar1111111111111111111111111111111111111" || clock.executable !== false || parsed.type !== "clock") throw new Error("Invalid clock");
      const time = object(parsed.info).unixTimestamp;
      if (!(typeof time === "bigint" || typeof time === "number" && Number.isSafeInteger(time))) throw new Error("Invalid clock time");
      for (let index = 0; index < batch.length; index++) {
        const [mint, amount] = batch[index], asset = assets.get(mint)!, value = response.value[index], metadata = parseMint(value);
        if (!metadata || metadata.decimals !== asset.decimals || metadata.tokenProgram !== asset.tokenProgram) throw new Error("Mint mismatch");
        const scale = mintMultiplier(value, BigInt(time));
        const baseAmount = decimalAmount(amount.raw, metadata.decimals);
        positions.push({ asset, rawAmount: amount.raw.toString(), decimals: metadata.decimals, baseAmount, uiAmount: scale.scaled ? scaledAmount(amount.raw, metadata.decimals, scale.multiplier) : baseAmount, ...scale, accounts: amount.accounts });
      }
    }
    } catch { catalogAvailable = false; }
    if (!catalogAvailable) positions.length = 0;
    return { cluster: network.cluster, walletCount: unique.length, positions, fetchedAt: Date.now(), status: "fresh", positionsStatus: catalogAvailable ? "fresh" : "unavailable", solLamports: solLamports.toString(), walletBalances: [...walletBalances.values()], usdcTotalAtoms: usdcTotalAtoms.toString(), usdcAvailableAtoms: usdcAvailableAtoms.toString() };
  };
}
