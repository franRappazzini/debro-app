import assert from "node:assert/strict";
import test from "node:test";
import { createSolanaRpc, getBase58Decoder, address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";
import { associatedWallets } from "../lib/portfolio/wallets.mts";
import { createPortfolioReader, type Portfolio } from "../lib/portfolio/holdings.mts";
import { createPortfolioHandler, createRequestLimit, createAssociatedPortfolioLoader } from "../lib/portfolio/api.mts";
import { tokenPrograms, type Asset, type Catalog } from "../lib/xstocks/catalog.mts";
import { walletNetworks, activeWalletNetwork, type WalletNetworkConfig } from "../lib/portfolio/networks.mts";
import { devnetGenesis } from "../lib/xstocks/devnet.mts";

// Entirely synthetic RPC fixtures: never submitted to any cluster.
const wallet = "11111111111111111111111111111111", other = "So11111111111111111111111111111111111111112";
const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
export const fixtureAsset: Asset = { id: "fixturex", issuerId: "fixture", ticker: "FIxtx", name: "Fixture", underlying: "FIX", exchange: null, type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "", mint, decimals: 8, tokenProgram: tokenPrograms[1], verification: "verified", halted: false };
const catalog: Catalog = { assets: [fixtureAsset], status: "fresh", fetchedAt: 0, cluster: "devnet", environment: "stage" };
const mintInfo = (program: string = tokenPrograms[1], extensions?: unknown[]) => ({ owner: program, executable: false, data: { program: program === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: program === tokenPrograms[0] || !extensions ? 82 : 300, parsed: { type: "mint", info: { isInitialized: true, decimals: 8, ...(extensions ? { extensions } : {}) } } } });
const scale = (multiplier = 1.5, newMultiplier = 2.5, newMultiplierEffectiveTimestamp: unknown = "100") => ({ extension: "scaledUiAmountConfig", state: { multiplier: String(multiplier), newMultiplier: String(newMultiplier), newMultiplierEffectiveTimestamp } });
function account(owner = wallet, raw = "100000000", program: string = tokenPrograms[1], pubkey = mint, accountMint = mint) {
  return { pubkey, account: { owner: program, executable: false, data: { program: program === tokenPrograms[0] ? "spl-token" : "spl-token-2022", space: 165, parsed: { type: "account", info: { owner, mint: accountMint, state: "initialized", tokenAmount: { amount: raw, decimals: 8 } } } } } };
}
function fixture({ accounts = (() => []) as (wallet: string, program: string) => unknown[], genesis = devnetGenesis, mintAccount = mintInfo(), chosenNetwork = activeWalletNetwork as WalletNetworkConfig, usdcAccount = { owner: tokenPrograms[0], executable: false, data: { program: "spl-token", space: 82, parsed: { type: "mint", info: { decimals: 6, isInitialized: true } } } }, fail = "", sol = BigInt("9007199254740993") } = {}) {
  const calls: { method: string; params: unknown[] }[] = [];
  const rpc = createSolanaRpc("https://api.devnet.solana.com");
  const fake = new Proxy(rpc, { get(_target, method) { return (...params: unknown[]) => ({ send: async () => {
    calls.push({ method: String(method), params });
    if (fail === method) throw new Error("private upstream failure");
    if (method === "getGenesisHash") return genesis;
    if (method === "getBalance") return { context: { slot: BigInt(120) }, value: sol };
    if (method === "getAccountInfo") return { context: { slot: BigInt(122) }, value: usdcAccount };
    if (method === "getTokenAccountsByOwner") {
      const filter = params[1] as { programId?: string; mint?: string };
      const program = filter.programId ?? (filter.mint === chosenNetwork.usdcMint ? chosenNetwork.usdcProgram : fixtureAsset.tokenProgram!);
      const rows = accounts(String(params[0]), String(program));
      return { context: { slot: BigInt(121) }, value: filter.mint ? rows.filter(row =>
        (row as ReturnType<typeof account>).account.data.parsed.info.mint === filter.mint) : rows };
    }
    if (method === "getMultipleAccounts") return { context: { slot: BigInt(123) }, value: [mintAccount, { owner: "Sysvar1111111111111111111111111111111111111", executable: false, data: { parsed: { type: "clock", info: { slot: BigInt(123), unixTimestamp: Math.floor(Date.now() / 1000) } } } }] };
    throw new Error("Unexpected method");
  } }); } });
  return { read: createPortfolioReader(fake, chosenNetwork), calls };
}
test("injected Mainnet metadata stays isolated from the active Devnet reader", async () => {
  const mainnet = fixture({ chosenNetwork: walletNetworks.mainnet, genesis: walletNetworks.mainnet.genesis });
  const result = await mainnet.read([wallet], catalog);
  assert.equal(result.cluster, "mainnet");
  assert.equal(result.positionsStatus, "unavailable");
  const mismatch = fixture({ chosenNetwork: walletNetworks.mainnet });
  await assert.rejects(mismatch.read([wallet], catalog), /Wrong cluster/u);
  assert.equal(mismatch.calls.length, 1);
  assert.equal(activeWalletNetwork.cluster, "devnet");
});
test("Privy server user association supports embedded/external Solana wallets and deduplicates", () => {
  const embedded = { type: "wallet", chain_type: "solana", address: wallet, wallet_client: "privy" };
  const external = { ...embedded, address: other, wallet_client: "unknown" };
  assert.deepEqual(associatedWallets({ id: "user", linked_accounts: [embedded, external, embedded, { type: "email" }, { ...external, chain_type: "ethereum" }] }, "user"), [wallet, other]);
  assert.deepEqual(associatedWallets({ id: "user", linked_accounts: [] }, "user"), []);
  const many = Array.from({ length: 201 }, (_, i) => ({ ...embedded, address: getBase58Decoder().decode(Uint8Array.from({ length: 32 }, (_, j) => j === 30 ? Math.floor(i / 256) : j === 31 ? i % 256 : 0)) }));
  assert.deepEqual(associatedWallets({ id: "user", linked_accounts: many }, "user"), many.map(account => account.address));
  assert.throws(() => associatedWallets({ id: "attacker", linked_accounts: [embedded] }, "user"));
  assert.throws(() => associatedWallets({ id: "user", linked_accounts: [{ ...embedded, address: "bad" }] }, "user"));
});
test("no wallet, empty wallets and zero balances produce no illustrative positions", async () => {
  const empty = fixture();
  assert.equal((await empty.read([], catalog)).walletCount, 0);
  assert.deepEqual((await empty.read([wallet], catalog)).positions, []);
  assert.equal(empty.calls.filter(c => c.method === "getTokenAccountsByOwner").length, 2);
  const zero = fixture({ accounts: (_w, program) => program === tokenPrograms[1] ? [account(wallet, "0")] : [] });
  assert.deepEqual((await zero.read([wallet], catalog)).positions, []);
});
test("portfolio reads all associated wallets without a wallet-count cap", async () => {
  const wallets = Array.from({ length: 12 }, (_, i) => getBase58Decoder().decode(
    Uint8Array.from({ length: 32 }, (_, j) => j === 31 ? i : 0)));
  const { read, calls } = fixture({ sol: BigInt(1) });
  const result = await read(wallets, catalog);
  assert.equal(result.walletCount, 12);
  assert.equal(result.solLamports, "12");
  assert.equal(calls.filter(call => call.method === "getTokenAccountsByOwner").length, 24);
});
for (const program of tokenPrograms) test(`positive exact balances, accounts/wallet aggregation and duplicates: ${program}`, async () => {
  const { read, calls } = fixture({ accounts: (w, p) => p === program ? w === wallet ? [account(w, "9007199254740993", program), account(w, "9007199254740993", program), account(w, "1", program, other)] : [account(w, "2", program, wallet)] : [], mintAccount: mintInfo(program) });
  const result = await read([wallet, other, wallet], { ...catalog, assets: [{ ...fixtureAsset, tokenProgram: program }] });
  assert.equal(result.walletCount, 2); assert.equal(result.positions.length, 1);
  assert.equal(result.positions[0].rawAmount, "9007199254740996");
  assert.equal(result.positions[0].baseAmount, "90071992.54740996"); assert.equal(result.positions[0].accounts, 3);
  assert.equal(calls.filter(c => c.method === "getTokenAccountsByOwner").length, 4);
});
test("native SOL is finalized and aggregated exactly across distinct wallets", async () => {
  const { read, calls } = fixture();
  const result = await read([wallet, other, wallet], catalog);
  assert.equal(result.solLamports, "18014398509481986");
  assert.equal(result.fundsStatus, "fresh");
  assert.deepEqual(result.observationSlots, { sol: "120", tokenPrograms: Object.fromEntries(tokenPrograms.map(program => [program, "121"])) });
  const balances = calls.filter(call => call.method === "getBalance");
  assert.equal(balances.length, 2);
  assert.deepEqual(balances[0].params[1], { commitment: "finalized" });
  assert.ok(calls.findIndex(call => call.method === "getGenesisHash") < calls.findIndex(call => call.method === "getBalance"));
});
test("a settlement floor is passed to every portfolio RPC read and enforced", async () => {
  const { read, calls } = fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] });
  await read([wallet], catalog, BigInt(120));
  for (const method of ["getBalance", "getAccountInfo", "getTokenAccountsByOwner", "getMultipleAccounts"]) {
    const call = calls.find(item => item.method === method)!;
    const options = call.params.at(-1) as { minContextSlot: bigint };
    assert.equal(options.minContextSlot, BigInt(120));
  }
  await assert.rejects(read([wallet], catalog, BigInt(121)), /Invalid RPC context slot/u);
});
test("scoped settlement reads use mint filters and preserve every owned account of the affected mint", async () => {
  const { read, calls } = fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? [account(wallet, "40"), account(wallet, "60", p, other)] : [] });
  const result = await read([wallet], catalog, BigInt(120), mint);
  assert.equal(result.scopeMint, mint);
  assert.equal(result.positions[0].rawAmount, "100");
  assert.equal(result.positions[0].accounts, 2);
  const filters = calls.filter(call => call.method === "getTokenAccountsByOwner").map(call => call.params[1]);
  assert.deepEqual(filters, [{ mint: activeWalletNetwork.usdcMint }, { mint }]);
  await assert.rejects(read([wallet, other], catalog, BigInt(120), mint), /Invalid portfolio scope/u);
  await assert.rejects(read([wallet], catalog, BigInt(120), other), /Invalid portfolio scope/u);
});
test("SOL zero requires a successful read; malformed balances fail closed", async () => {
  assert.equal((await fixture({ sol: BigInt(0) }).read([wallet], catalog)).solLamports, "0");
  await assert.rejects(fixture({ sol: BigInt(-1) }).read([wallet], catalog));
});
test("USDC aggregates exact total and unfrozen balances separately per owned wallet", async () => {
  const usdc = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
  function entry(owner: string, raw: string, key: string, state: string) {
    const item = account(owner, raw, tokenPrograms[0], key, usdc);
    item.account.data.parsed.info.state = state;
    item.account.data.parsed.info.tokenAmount.decimals = 6;
    return item;
  }
  const open = entry(wallet, "9007199254740993", mint, "initialized");
  const frozen = entry(wallet, "10", other, "frozen");
  const linked = entry(other, "2", wallet, "initialized");
  const { read } = fixture({ accounts: (w, p) => p !== tokenPrograms[0] ? [] : w === wallet ? [open, open, frozen] : [linked] });
  const result = await read([wallet, other], catalog);
  assert.equal(result.usdcTotalAtoms, "9007199254741005");
  assert.equal(result.usdcAvailableAtoms, "9007199254740995");
  assert.equal(result.walletBalances?.[0].usdcTotalAtoms, "9007199254741003");
  assert.equal(result.walletBalances?.[0].usdcAvailableAtoms, "9007199254740993");
  assert.equal(result.walletBalances?.[1].usdcAvailableAtoms, "2");
  assert.deepEqual(result.tokenAccounts?.map(({ address, atoms, state }) => ({ address, atoms, state })), [
    { address: mint, atoms: "9007199254740993", state: "initialized" },
    { address: other, atoms: "10", state: "frozen" },
    { address: wallet, atoms: "2", state: "initialized" },
  ]);
});
test("token accounts are labelled ATA only when the derived address matches, per wallet and program", async () => {
  const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
  const derive = (owner: string, program: string) => getProgramDerivedAddress({ programAddress: address(ataProgram), seeds: [
    getAddressEncoder().encode(address(owner)), getAddressEncoder().encode(address(program)), getAddressEncoder().encode(address(mint)),
  ] }).then(([derived]) => derived);
  const walletAta = await derive(wallet, tokenPrograms[1]), otherAta = await derive(other, tokenPrograms[1]);
  // The ATA seed includes the token program: the same wallet/mint under the other program is a different address.
  assert.notEqual(walletAta, await derive(wallet, tokenPrograms[0]));
  const { read } = fixture({ accounts: (w, p) => p === tokenPrograms[1]
    ? w === wallet ? [account(w, "5", p, walletAta), account(w, "7", p, mint)] : [account(w, "3", p, otherAta)] : [] });
  const result = await read([wallet, other], catalog);
  assert.deepEqual(result.tokenAccounts?.map(({ address, owner, isAta }) => ({ address, owner, isAta })), [
    { address: walletAta, owner: wallet, isAta: true },
    { address: mint, owner: wallet, isAta: false },
    { address: otherAta, owner: other, isAta: true },
  ]);
});
test("USDC mint must be initialized legacy token with six decimals", async () => {
  for (const usdcAccount of [null, mintInfo(tokenPrograms[0]), mintInfo(tokenPrograms[1])]) {
    await assert.rejects(fixture({ usdcAccount: usdcAccount as never }).read([wallet], catalog), /Invalid USDC mint/u);
  }
});
test("Scaled UI multiplier uses on-chain time, including the exact activation boundary", async () => {
  const value = mintInfo(tokenPrograms[1], [scale()]);
  const { read } = fixture({ mintAccount: value, accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] });
  const position = (await read([wallet], catalog)).positions[0];
  assert.equal(position.uiAmount, "2.5"); assert.equal(position.rawAmount, "100000000"); assert.equal(position.baseAmount, "1");
});
test("scheduled multiplier activation is retained in portfolio evidence", async () => {
  const activation = Math.floor(Date.now() / 1000) + 3600;
  const { read } = fixture({ mintAccount: mintInfo(tokenPrograms[1], [scale(1.5, 2.5, String(activation))]),
    accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] });
  const position = (await read([wallet], catalog)).positions[0];
  assert.equal(position.multiplierChangeAt, activation * 1000);
  assert.equal(position.uiAmount, "1.5");
});
test("unknown mint ignored; catalog status, owner, decimal, program and conflicting duplicates fail closed", async () => {
  const unknown = fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? [account(wallet, "100", p, mint, other)] : [] });
  assert.deepEqual((await unknown.read([wallet], catalog)).positions, []);
  const unavailableCatalog = await fixture().read([wallet], { ...catalog, status: "stale" });
  assert.equal((await fixture().read([wallet], null)).positionsStatus, "unavailable");
  assert.equal(unavailableCatalog.positionsStatus, "unavailable");
  assert.equal(unavailableCatalog.solLamports, "9007199254740993");
  for (const entries of [[account(other)], [account(), account(wallet, "2")], [{ ...account(), account: { ...account().account, owner: tokenPrograms[0] } }], [account(wallet, "18446744073709551616")]]) {
    const result = await fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? entries : [] }).read([wallet], catalog);
    assert.equal(result.positionsStatus, "unavailable");
    assert.equal(result.positions.length, 0);
  }
  await assert.rejects(fixture({ accounts: () => [account()], mintAccount: mintInfo(tokenPrograms[0]) }).read([wallet], catalog));
  assert.equal((await fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] }).read([wallet], { ...catalog, assets: [{ ...fixtureAsset, decimals: 9 }] })).positionsStatus, "unavailable");
});
test("duplicate token accounts with conflicting frozen state fail closed", async () => {
  const initialized = account();
  const frozen = structuredClone(initialized);
  frozen.account.data.parsed.info.state = "frozen";
  const { read } = fixture({ accounts: (_w, p) => p === tokenPrograms[1] ? [initialized, frozen] : [] });
  assert.equal((await read([wallet], catalog)).positionsStatus, "unavailable");
});
test("RPC errors and wrong cluster never return partial positions", async () => {
  for (const fail of ["getGenesisHash", "getBalance", "getAccountInfo", "getTokenAccountsByOwner"]) await assert.rejects(fixture({ fail, accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] }).read([wallet], catalog));
  const failedMint = await fixture({ fail: "getMultipleAccounts", accounts: (_w, p) => p === tokenPrograms[1] ? [account()] : [] }).read([wallet], catalog);
  assert.equal(failedMint.positionsStatus, "unavailable");
  assert.equal(failedMint.solLamports, "9007199254740993");
  const wrong = fixture({ genesis: "mainnet-is-forbidden" });
  await assert.rejects(wrong.read([wallet], catalog)); assert.equal(wrong.calls.length, 1);
});
test("protected API rejects invalid/expired sessions and client addresses before loading; hides failures", async () => {
  const result: Portfolio = { cluster: "devnet", walletCount: 0, positions: [], status: "fresh", fetchedAt: 0 };
  let loads = 0;
  const load = async (id: string) => { assert.equal(id, "verified-user"); loads++; return result; };
  const verify = async (token?: string) => token === "valid" ? { userId: "verified-user", sessionId: "session", expiresAt: 2 } : null;
  const handle = createPortfolioHandler({ verify, load, now: () => 1_000 });
  const request = (suffix = "", token = "valid") => new Request(`https://app.test/api/portfolio${suffix}`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal((await handle(request("", "invalid"))).status, 401); assert.equal(loads, 0);
  assert.equal((await handle(request("?address=attacker"))).status, 400); assert.equal(loads, 0);
  const response = await handle(request()); assert.equal(response.status, 200); assert.match(response.headers.get("cache-control")!, /no-store/u);
  assert.deepEqual(await response.json(), result);
  assert.equal((await createPortfolioHandler({ verify, load, now: () => 2_000 })(request())).status, 401);
  const unavailable = await createPortfolioHandler({ verify, now: () => 1_000, load: async () => { throw new Error("secret"); } })(request());
  assert.equal(unavailable.status, 503); assert.equal((await unavailable.text()).includes("secret"), false);
  assert.equal((await createPortfolioHandler({ verify, load, now: () => 1_000, allow: () => false })(request())).status, 429);
  assert.equal((await handle(new Request("https://app.test/api/portfolio", { headers: { authorization: "invalid" } }), "valid")).status, 401);
});
test("bounded request windows and expiry during refresh", async () => {
  let time = 0;
  const limit = createRequestLimit(() => time);
  for (let i = 0; i < 12; i++) assert.equal(limit("user"), true);
  assert.equal(limit("user"), false); assert.equal(limit("other"), true);
  time = 60_000; assert.equal(limit("user"), true);
  const response = await createPortfolioHandler({ now: () => time, verify: async () => ({ userId: "user", sessionId: "s", expiresAt: 61 }), load: async () => { time = 61_000; return {} as Portfolio; } })(new Request("https://app.test/api/portfolio"));
  assert.equal(response.status, 401);
});

test("portfolio minimum slot accepts only the canonical selected-wallet request", async () => {
  const verify = async () => ({ userId: "user", sessionId: "session", expiresAt: 9999 });
  const load = async () => ({ status: "fresh", cluster: "mainnet", fetchedAt: 1, walletCount: 1, positions: [] } as Portfolio);
  const request = (suffix: string) => new Request(`https://app.test/api/portfolio${suffix}`);
  const handler = createPortfolioHandler({ verify, load, now: () => 1, selectedWallet: wallet, minSlot: "121" });
  assert.equal((await handler(request(`?wallet=${wallet}&minSlot=121`))).status, 200);
  assert.equal((await handler(request(`?wallet=${wallet}&minSlot=121&minSlot=122`))).status, 400);
  for (const bad of ["01", "-1", "18446744073709551616", "1e3"]) {
    const invalid = createPortfolioHandler({ verify, load, now: () => 1, selectedWallet: wallet, minSlot: bad });
    assert.equal((await invalid(request(`?wallet=${wallet}&minSlot=${bad}`))).status, 400);
  }
  const scoped = createPortfolioHandler({ verify, load, now: () => 1, selectedWallet: wallet, minSlot: "121", assetId: "aaplx" });
  assert.equal((await scoped(request(`?wallet=${wallet}&minSlot=121&asset=aaplx`))).status, 200);
  assert.equal((await scoped(request(`?wallet=${wallet}&minSlot=121&asset=aaplx&asset=other`))).status, 400);
  const noFloor = createPortfolioHandler({ verify, load, now: () => 1, selectedWallet: wallet, assetId: "aaplx" });
  assert.equal((await noFloor(request(`?wallet=${wallet}&asset=aaplx`))).status, 400);
});

test("fresh verified association survives balance failure without fabricating funds", async () => {
  const load = createAssociatedPortfolioLoader({ resolve: async userId => { assert.equal(userId, "verified"); return [wallet, other]; }, catalog: async () => catalog, read: async () => { throw Error("RPC secret"); }, now: () => 123 });
  const result = await load("verified");
  assert.deepEqual(result.associatedWallets, [wallet, other]);
  assert.equal(result.fundsStatus, "unavailable"); assert.equal(result.positionsStatus, "unavailable");
  assert.equal(result.walletBalances, undefined); assert.equal(result.solLamports, undefined);
  assert.equal(result.fetchedAt, 123);
  await assert.rejects(createAssociatedPortfolioLoader({ resolve: async () => { throw Error("association unavailable"); }, catalog: async () => catalog, read: async () => result })("verified"));
});

test("canary portfolio retains only an authorized wallet association when indexing fails", async () => {
  const { createCanaryPortfolioLoader } = await import("../lib/portfolio/api.mts");
  let reads = 0;
  const loader = createCanaryPortfolioLoader({ now: () => 10_000,
    resolve: async userId => userId === "user" ? [wallet] : [],
    read: async selected => { assert.equal(selected, wallet); reads++; throw new Error("indexer unavailable"); } });
  const result = await loader("user", wallet);
  assert.equal(reads, 1); assert.deepEqual(result.associatedWallets, [wallet]);
  assert.equal(result.associationVerifiedAt, 10_000);
  assert.equal(result.fundsStatus, "unavailable"); assert.equal(result.positionsStatus, "unavailable");
  assert.equal(result.solLamports, undefined); assert.equal(result.usdcTotalAtoms, undefined);
  await assert.rejects(loader("other-user", wallet), /wallet-not-associated/u);
  assert.equal(reads, 1);
});
