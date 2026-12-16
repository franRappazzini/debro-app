import { address, getAddressEncoder, getBase58Decoder, type createSolanaRpc } from "@solana/kit";
import { verifiedAssets } from "../../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../../lib/portfolio/networks.mts";
import { JUPITER_SWAP_PROGRAM } from "../../lib/transactions/jupiter-managed-swap.mts";
import { takerTokenAddress } from "../../lib/transactions/jupiter-order-inspection.mts";
import { decodeV0Transaction, resolveV0Transaction } from "../../lib/transactions/wire.mts";
import { clockAddress } from "../../lib/xstocks/mint-amounts.mts";

const system = "11111111111111111111111111111111";
const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: 6 };
const stock = verifiedAssets.find(item => item.assetId === "aaplx")!;
const context = { slot: BigInt(100) };
const response = (value: unknown) => ({ send: async () => ({ context, value }) });
const account = (pubkey: string, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
function snapshot(owner: string, lamports: number, bytes = Buffer.alloc(0)) {
  return { owner, executable: false, lamports, data: [bytes.toString("base64"), "base64"] };
}

export async function externalFixture(wallet: string, direction: "buy" | "sell" = "buy",
  inputAtoms = "1000000", outputAtoms = "270000", slippageBps = 100, createAta = false, sol = 10000000,
  budget: { units: number | null; fee: number } = { units: 100000, fee: 5120 }) {
  const [input, output] = await Promise.all((direction === "buy" ? [usdc, stock] : [stock, usdc]).map(async leg =>
    ({ ...leg, ata: await takerTokenAddress(wallet, leg) })));
  const inputMint = input.mint;
  const outputMint = output.mint;
  const intent = { id: "fixture", wallet, inputMint, outputMint, inputAtoms, slippageBps,
    quantityScale: { numerator: "3", denominator: "200000000" } };
  // Exact RouteV2 data from unsigned /build 1 USDC → AAPLx (80 bps RTSE).
  // Keep the route ABI and replace economic fields for each case.
  const route = Buffer.from("bb64facc31c4af1440420f0000000000c276040000000000500000000000010000002f000010270001", "hex");
  route.writeBigUInt64LE(BigInt(inputAtoms), 8);
  route.writeBigUInt64LE(BigInt(outputAtoms), 16);
  route.writeUInt16LE(slippageBps, 24);
  if (direction === "sell") route[35] = 1;
  const raw = {
    inputMint, outputMint, inAmount: inputAtoms, outAmount: outputAtoms,
    otherAmountThreshold: String(BigInt(outputAtoms) * BigInt(10000 - slippageBps) / BigInt(10000)),
    slippageBps, swapMode: "ExactIn", transactionVersion: 0, priceImpactPct: "0",
    computeBudgetInstructions: [{ programId: "ComputeBudget111111111111111111111111111111",
      accounts: [], data: Buffer.from("03e803000000000000", "hex").toString("base64") }],
    setupInstructions: createAta ? [{ programId: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", data: "AQ==",
      accounts: [account(wallet, true, true), account(output.ata, true), account(wallet), account(outputMint),
        account(system), account(output.tokenProgram)] }] : [],
    swapInstruction: { programId: JUPITER_SWAP_PROGRAM, data: route.toString("base64"),
      accounts: [account(wallet, false, true), account(input.ata, true), account(output.ata, true),
        account(inputMint), account(outputMint), account(input.tokenProgram), account(output.tokenProgram),
        account(JUPITER_SWAP_PROGRAM), account("D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf"), account(JUPITER_SWAP_PROGRAM)] },
    cleanupInstruction: null, otherInstructions: [], tipInstruction: null, addressesByLookupTableAddress: null,
    blockhashWithMetadata: { blockhash: Array(32).fill(1), lastValidBlockHeight: 200 },
  };
  const size = outputMint === stock.mint ? 170 : 165;
  const rent = createAta ? 1500000 : 0;
  const fee = budget.fee;
  function token(leg: typeof input, atoms: string) {
    const bytes = Buffer.alloc(leg.mint === stock.mint ? 170 : 165);
    bytes.set(getAddressEncoder().encode(address(leg.mint)));
    bytes.set(getAddressEncoder().encode(address(wallet)), 32);
    bytes.writeBigUInt64LE(BigInt(atoms), 64);
    bytes[108] = 1;
    if (bytes.length > 165) bytes.set([2, 7], 165);
    return snapshot(leg.tokenProgram, 1500000, bytes);
  }
  const before = new Map<string, ReturnType<typeof snapshot> | null>([
    [wallet, snapshot(system, sol)], [input.ata, token(input, inputAtoms)], [output.ata, createAta ? null : token(output, "0")],
  ]);
  const after = new Map([[wallet, snapshot(system, sol - fee - rent)], [input.ata, token(input, "0")], [output.ata, token(output, outputAtoms)]]);
  const parsed = new Map<string, unknown>([
    [stock.mint, { owner: stock.tokenProgram, executable: false, data: { program: "spl-token-2022", space: 300,
      parsed: { type: "mint", info: { isInitialized: true, decimals: stock.decimals, extensions: [
        { extension: "scaledUiAmountConfig", state: { multiplier: "1.5", newMultiplier: "1.5", newMultiplierEffectiveTimestamp: "0" } },
      ] } } } }],
    [clockAddress, { owner: "Sysvar1111111111111111111111111111111111111", executable: false,
      data: { parsed: { type: "clock", info: { slot: context.slot, unixTimestamp: Math.floor(Date.now() / 1000) } } } }],
    [output.ata, before.get(output.ata)],
  ]);

  const observation = address("11111111111111111111111111111113");
  async function meta(encoded: string) {
    const wire = await resolveV0Transaction(decodeV0Transaction(encoded));
    const balance = (leg: typeof input, amount: string) => ({ owner: wallet, programId: leg.tokenProgram, mint: leg.mint,
      accountIndex: wire.accounts.findIndex(a => a.address === leg.ata), uiTokenAmount: { amount, decimals: leg.decimals } });
    const readonly = wire.accounts.some(a => a.address === observation)
      ? [balance({ ...input, ata: observation }, "42")] : [];
    const cpi = (programId: string, type: string, info: object) => ({ programId, stackHeight: 2, parsed: { type, info } });
    const transfer = (leg: typeof input, source: string, destination: string, authority: string, amount: string) =>
      cpi(leg.tokenProgram, "transferChecked", { source, destination, authority, mint: leg.mint, tokenAmount: { amount, decimals: leg.decimals } });
    return { err: null, fee, loadedAddresses: wire.loadedAddresses,
      preBalances: wire.accounts.map(a => before.get(a.address)?.lamports ?? 0),
      postBalances: wire.accounts.map(a => after.get(a.address)?.lamports ?? 0),
      preTokenBalances: [...readonly, balance(input, inputAtoms), ...createAta ? [] : [balance(output, "0")]],
      postTokenBalances: [...readonly, balance(input, "0"), balance(output, outputAtoms)],
      innerInstructions: [...createAta ? [{ index: 2, instructions: [
        cpi(output.tokenProgram, "getAccountDataSize", { mint: outputMint }),
        cpi(system, "createAccount", { source: wallet, newAccount: output.ata, owner: output.tokenProgram, space: size, lamports: rent }),
        cpi(output.tokenProgram, "initializeImmutableOwner", { account: output.ata }),
        cpi(output.tokenProgram, "initializeAccount3", { account: output.ata, owner: wallet, mint: outputMint }),
      ] }] : [], { index: createAta ? 3 : 2, instructions: [
        transfer(input, input.ata, "pool", wallet, inputAtoms), transfer(output, "pool", output.ata, "authority", outputAtoms),
      ] }],
    };
  }
  const rpc = {
    getGenesisHash: () => ({ send: async () => network.genesis }),
    getBlockHeight: () => ({ send: async () => context.slot }),
    isBlockhashValid: () => response(true),
    getMultipleAccounts: (keys: string[], options: { encoding: string }) =>
      response(keys.map(key => (options.encoding === "jsonParsed" ? parsed : before).get(key) ?? null)),
    getMinimumBalanceForRentExemption: (bytes: bigint) => ({ send: async () => BigInt(bytes ? 1500000 : 650000) }),
    getFeeForMessage: () => response(BigInt(fee)),
    simulateTransaction: (encoded: string, options: { replaceRecentBlockhash?: boolean; accounts?: { addresses: string[] } }) => ({ send: async () => ({
      context, value: { err: budget.units === null ? "InsufficientFundsForFee" : null, unitsConsumed: BigInt(budget.units ?? 100000),
        ...options.replaceRecentBlockhash ? { replacementBlockhash: {
          blockhash: getBase58Decoder().decode(Uint8Array.from(raw.blockhashWithMetadata.blockhash)),
          lastValidBlockHeight: BigInt(raw.blockhashWithMetadata.lastValidBlockHeight),
        } } : {},
        ...options.accounts ? {
          ...await meta(encoded), accounts: options.accounts.addresses.map(key => after.get(key) ?? null),
        } : {} },
    }) }),
  } as unknown as ReturnType<typeof createSolanaRpc>;
  return { raw, rpc, inputMint, outputMint, intent, meta, observation };
}
