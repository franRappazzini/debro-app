// Public read-only Devnet integration check. No credentials, signer, writes or simulation.
import assert from "node:assert/strict";
import { address, createSolanaRpc } from "@solana/kit";
import { createPortfolioReader } from "../lib/portfolio/holdings.mts";
import { clockAddress, readMintAmountEvidence, readMintClock } from "../lib/xstocks/mint-amounts.mts";
import { parseMint } from "../lib/xstocks/catalog.mts";
import { devnetGenesis } from "../lib/xstocks/devnet.mts";
const rpc = createSolanaRpc("https://api.devnet.solana.com");
const abortSignal = AbortSignal.timeout(20_000);
assert.equal(await rpc.getGenesisHash().send({ abortSignal }), devnetGenesis);
const response = await fetch("https://api.stage.backed.fi/api/v2/public/assets?network=Solana&page=0&pageSize=100", { signal: abortSignal });
assert.equal(response.status, 200);
const { nodes } = await response.json();
const mint = nodes.flatMap(node => node.deployments).find(deployment => deployment.network === "Solana").address;
const accounts = await rpc.getMultipleAccounts([address(mint), address(clockAddress)], { encoding: "jsonParsed", commitment: "finalized" }).send({ abortSignal });
const metadata = parseMint(accounts.value[0]);
assert.ok(metadata);
const clock = readMintClock(accounts.value[1], accounts.context.slot, Date.now());
const scale = readMintAmountEvidence(accounts.value[0], { ...metadata, mint, cluster: "devnet" }, clock);
assert.ok(scale.multiplier > 0);
// Public Clock sysvar address is a non-user empty-owner read probe.
const empty = await createPortfolioReader(rpc)(["SysvarC1ock11111111111111111111111111111111"], { status: "fresh", assets: [], fetchedAt: Date.now(), cluster: "devnet", environment: "stage" });
assert.equal(empty.positions.length, 0);
console.log(JSON.stringify({ cluster: "devnet", genesisValidated: true, tokenProgramsQueried: 2, emptyPublicProbe: true, realMintConfigAndClockParsed: true, positiveHoldingsVerified: false, scaledHoldingsVerified: false }));
