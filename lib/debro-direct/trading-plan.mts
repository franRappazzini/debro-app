import { AccountRole, address, type Address, type Instruction } from "@debro-direct/solana-kit";
import {
  ACCOUNT_DISCRIMINATORS, ACCOUNT_SIZES, ASSOCIATED_TOKEN_PROGRAM_ID, DEVNET_DSTOCK_MINT as BASE,
  DEVNET_DUSDC_MINT as QUOTE, DEVNET_MARKET_ADDRESS as MARKET, DEVNET_PROGRAM_ID as PROGRAM,
  SPL_TOKEN_PROGRAM_ID as TOKEN, SYSTEM_PROGRAM_ID as SYSTEM, buildInitializeMakerStateInstruction,
  buildTokenAccountSetupInstructions, deriveAssociatedTokenAddress, deriveMakerStatePda, deriveOrderPda,
  deriveVaultPda, encodeCancelOrderData, encodeCreateOrderData, encodeFillOrderData,
  encodeInitializeMakerStateData, getMarket, getOrder, getOrderVaultBalance, getTokenAccountOrNull,
  prepareCancelOrder, prepareCreateOrder, prepareFillOrder, prepareMakerOnboarding, type DeBroRpc,
} from "@debro-direct/sdk";
import { base58Decode } from "./address.mts";
import { MAX_TRADE_ATOMS, type DirectIntent, type TradeReview } from "./trading-intent.mts";

export const tradeCommitment = "confirmed" as const;
const config = { commitment: tradeCommitment };
const TOKEN_ACCOUNT_SIZE = 165;
const { READONLY: R, WRITABLE: W, WRITABLE_SIGNER: S } = AccountRole;

export type Transfer = {
  from: string; mint: string; to: string; authority: string; recipient: string; atoms: string;
};
export type AccountCreation = { address: string; size: number; mint?: string; owner?: string };
export type TradeEffects = {
  created: AccountCreation[];
  transfers: Transfer[];
  vault?: string;
  allEscrowRefund?: Transfer;
};
export type BuildTradePlanOptions = {
  /** Only used by the explicit legacy fallback for a verified oversized atomic plan. */
  legacyFallback?: boolean;
};

type ProjectedAccount = {
  owner: Address;
  lamports: bigint;
  space: bigint;
  executable: boolean;
  data: [string, "base64"];
};

function expectedInstruction(programAddress: Address, accounts: [Address, AccountRole][], data: Uint8Array): Instruction {
  return { programAddress, accounts: accounts.map(([accountAddress, role]) => ({ address: accountAddress, role })), data };
}

export function assertTradeInstructions(actual: readonly Instruction[], expected: readonly Instruction[]) {
  if (actual.length !== expected.length || !actual.length || !actual.every((ix, index) => {
    const policy = expected[index];
    return ix.programAddress === policy.programAddress && ix.data && policy.data &&
      Buffer.from(ix.data).equals(Buffer.from(policy.data)) &&
      ix.accounts?.length === policy.accounts?.length &&
      ix.accounts?.every((account, slot) => {
        const allowed = policy.accounts?.[slot];
        return account.address === allowed?.address && account.role === allowed.role;
      });
  })) throw new Error("unexpected-instructions");
}

function u64Bytes(value: bigint): Uint8Array {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}

function publicKeyBytes(value: Address | string): Uint8Array {
  const bytes = base58Decode(String(value));
  if (!bytes || bytes.length !== 32) throw new Error("invalid-address");
  return bytes;
}

function projectedAccount(owner: Address, size: number, contents: readonly Uint8Array[]): ProjectedAccount {
  const bytes = Buffer.alloc(size);
  Buffer.concat(contents.map(part => Buffer.from(part))).copy(bytes);
  return { owner, lamports: BigInt(1), space: BigInt(size), executable: false, data: [bytes.toString("base64"), "base64"] };
}

/** Projection of the MakerState that the canonical init instruction will create. */
function projectedMakerState(maker: Address, bump: number): ProjectedAccount {
  return projectedAccount(PROGRAM, ACCOUNT_SIZES.MakerState, [
    ACCOUNT_DISCRIMINATORS.MakerState, publicKeyBytes(MARKET), publicKeyBytes(maker), u64Bytes(BigInt(0)),
    Uint8Array.of(bump),
  ]);
}

/** Projection of an idempotent ATA: valid, empty, and owned by its recipient. */
function projectedTokenAccount(mint: Address, owner: Address): ProjectedAccount {
  return projectedAccount(TOKEN, TOKEN_ACCOUNT_SIZE, [publicKeyBytes(mint), publicKeyBytes(owner),
    u64Bytes(BigInt(0)), Buffer.alloc(36), Uint8Array.of(1)]);
}

/**
 * One read per address for the duration of a plan. Every SDK helper therefore
 * observes the same confirmed snapshot instead of re-reading between setup and
 * trading preparation.
 */
function memoizedReads(rpc: DeBroRpc): DeBroRpc {
  const cache = new Map<string, Promise<unknown>>();
  const getAccountInfo = ((key: Parameters<DeBroRpc["getAccountInfo"]>[0],
    options: Parameters<DeBroRpc["getAccountInfo"]>[1]) => ({
    send() {
      const id = String(key);
      let pending = cache.get(id);
      if (!pending) {
        pending = Promise.resolve(rpc.getAccountInfo(key, options).send()).catch(error => {
          cache.delete(id);
          throw error;
        });
        cache.set(id, pending);
      }
      return pending;
    },
  })) as DeBroRpc["getAccountInfo"];
  return { getAccountInfo, getProgramAccounts: rpc.getProgramAccounts } as DeBroRpc;
}

/**
 * Let the SDK build the unchanged trading instruction against the state that
 * the reviewed setup instructions will create in this same transaction. Only
 * addresses that are absent from the confirmed snapshot are projected, and the
 * projection never invents a funded token balance.
 */
function withProjectedSetup(rpc: DeBroRpc, accounts: ReadonlyMap<string, ProjectedAccount>): DeBroRpc {
  if (!accounts.size) return rpc;
  const getAccountInfo = ((key: Parameters<DeBroRpc["getAccountInfo"]>[0],
    options: Parameters<DeBroRpc["getAccountInfo"]>[1]) => ({
    async send() {
      const projected = accounts.get(String(key));
      return projected ? { value: projected } : rpc.getAccountInfo(key, options).send();
    },
  })) as DeBroRpc["getAccountInfo"];
  return { getAccountInfo, getProgramAccounts: rpc.getProgramAccounts } as DeBroRpc;
}

export async function buildTradePlan(
  rpc: DeBroRpc, wallet: string, intent: DirectIntent, afterSetup = false, options: BuildTradePlanOptions = {},
) {
  const payer = address(wallet);
  const reads = memoizedReads(rpc);
  const makerState = (await deriveMakerStatePda(MARKET, payer, PROGRAM)).address;
  const market = await getMarket(reads, config);
  const review: Omit<TradeReview, "fee" | "rent" | "sol"> = {
    wallet, intent, maker: wallet, order: null, baseAtoms: null, quoteAtoms: null,
    refundAtoms: null, refundMint: null, setupAccounts: 0, makerState: null,
  };
  const effects: TradeEffects = { created: [], transfers: [] };
  let instructions: readonly Instruction[];
  let expected: readonly Instruction[];

  async function tokenAccount(owner: Address, mint: Address) {
    const ata = await deriveAssociatedTokenAddress(owner, mint);
    const account = await getTokenAccountOrNull(reads, ata, config);
    if (account && (account.state !== 1 || account.mint !== mint || account.owner !== owner)) {
      throw new Error("invalid-token-account");
    }
    return { ata, account };
  }

  if (intent.operation === "setup") {
    const setup = await prepareMakerOnboarding({ rpc: reads, maker: payer, config });
    instructions = setup.instructions;
    const policy: Instruction[] = [];
    if (!setup.makerState) {
      policy.push(expectedInstruction(PROGRAM, [[payer, S], [MARKET, R], [makerState, W], [SYSTEM, R]],
        encodeInitializeMakerStateData()));
      effects.created.push({ address: makerState, size: ACCOUNT_SIZES.MakerState });
      review.makerState = makerState;
    }
    for (const mint of [BASE, QUOTE]) {
      const { ata, account } = await tokenAccount(payer, mint);
      if (account) continue;
      policy.push(expectedInstruction(ASSOCIATED_TOKEN_PROGRAM_ID,
        [[payer, S], [ata, W], [payer, R], [mint, R], [SYSTEM, R], [TOKEN, R]], Uint8Array.of(1)));
      effects.created.push({ address: ata, size: TOKEN_ACCOUNT_SIZE, mint, owner: payer });
      review.setupAccounts += 1;
    }
    if (!instructions.length && !policy.length) throw new Error("setup-complete");
    assertTradeInstructions(instructions, policy);
    return {
      review: { ...review, fee: "0", rent: "0", sol: "0" },
      effects,
      prepared: { instructions, actionInstruction: instructions[0], setupInstructions: [],
        requiredSigners: [payer], details: {}, warnings: [] },
    };
  }

  /**
   * A fill never touches the taker's Maker State. Every other operation is
   * prepared against the projected post-setup state so the setup and the
   * original trading instruction can share one signed transaction.
   */
  const onboarding = await prepareMakerOnboarding({ rpc: reads, maker: payer, config });
  const cancelledOrder = intent.operation === "cancel"
    ? await getOrder(reads, address(intent.order), config) : null;
  if (cancelledOrder && cancelledOrder.maker !== payer) throw new Error("not-order-owner");
  const requiredMints: readonly Address[] = cancelledOrder
    ? [cancelledOrder.side === "ask" ? BASE : QUOTE] : [BASE, QUOTE];
  const needMakerState = intent.operation !== "fill" && onboarding.makerState === null;
  const payerMissingMints = requiredMints.filter(mint =>
    !onboarding.tokenAccounts.some(account => account.mint === mint && account.exists));
  const fillOrder = intent.operation === "fill" ? await getOrder(reads, address(intent.order), config) : null;
  const makerMissing: { mint: Address; ata: Address }[] = [];
  if (fillOrder) {
    for (const mint of [BASE, QUOTE]) {
      const ata = await deriveAssociatedTokenAddress(fillOrder.maker, mint);
      if (await getTokenAccountOrNull(reads, ata, config) === null) makerMissing.push({ mint, ata });
    }
  }
  const needSetup = needMakerState || payerMissingMints.length > 0 || makerMissing.length > 0;

  const setupInstructions: Instruction[] = [];
  const setupPolicy: Instruction[] = [];
  const projections = new Map<string, ProjectedAccount>();
  if (needMakerState) {
    setupInstructions.push(await buildInitializeMakerStateInstruction({
      maker: payer, marketAddress: MARKET, programAddress: PROGRAM,
    }));
    setupPolicy.push(expectedInstruction(PROGRAM, [[payer, S], [MARKET, R], [makerState, W], [SYSTEM, R]],
      encodeInitializeMakerStateData()));
    effects.created.push({ address: makerState, size: ACCOUNT_SIZES.MakerState });
    projections.set(makerState, projectedMakerState(payer, (await deriveMakerStatePda(MARKET, payer, PROGRAM)).bump));
    review.makerState = makerState;
  }
  for (const mint of payerMissingMints) {
    const ata = await deriveAssociatedTokenAddress(payer, mint);
    setupPolicy.push(expectedInstruction(ASSOCIATED_TOKEN_PROGRAM_ID,
      [[payer, S], [ata, W], [payer, R], [mint, R], [SYSTEM, R], [TOKEN, R]], Uint8Array.of(1)));
    effects.created.push({ address: ata, size: TOKEN_ACCOUNT_SIZE, mint, owner: payer });
    projections.set(ata, projectedTokenAccount(mint, payer));
  }
  if (payerMissingMints.length > 0) {
    setupInstructions.push(...(await buildTokenAccountSetupInstructions({
      payer, owner: payer, mints: payerMissingMints,
    })).instructions);
  }
  for (const account of makerMissing) {
    setupPolicy.push(expectedInstruction(ASSOCIATED_TOKEN_PROGRAM_ID,
      [[payer, S], [account.ata, W], [fillOrder!.maker, R], [account.mint, R], [SYSTEM, R], [TOKEN, R]],
      Uint8Array.of(1)));
    effects.created.push({ address: account.ata, size: TOKEN_ACCOUNT_SIZE,
      mint: account.mint, owner: fillOrder!.maker });
    projections.set(account.ata, projectedTokenAccount(account.mint, fillOrder!.maker));
  }
  if (makerMissing.length > 0) {
    setupInstructions.push(...(await buildTokenAccountSetupInstructions({
      payer, owner: fillOrder!.maker, mints: makerMissing.map(account => account.mint),
    })).instructions);
  }
  if (setupInstructions.length) assertTradeInstructions(setupInstructions, setupPolicy);
  review.setupAccounts = payerMissingMints.length + makerMissing.length;

  // A finalized setup that still lacks its accounts is a stale read, never a
  // reason to create a second setup transaction.
  if (needSetup && afterSetup) throw new Error(needMakerState ? "missing-maker-state" : "missing-token-account");

  if (needSetup && options.legacyFallback) {
    return {
      review: { ...review, intent: { operation: "setup" } as DirectIntent, fee: "0", rent: "0", sol: "0" },
      effects,
      prepared: { instructions: setupInstructions, actionInstruction: setupInstructions[0],
        setupInstructions: [], requiredSigners: [payer], details: {}, warnings: [] },
      followUp: intent,
    };
  }

  const tradeRpc = withProjectedSetup(reads, projections);
  if (intent.operation === "create") {
    const { side } = intent;
    const price = BigInt(intent.price);
    const baseLots = BigInt(intent.lots);
    if (price % market.priceTick !== BigInt(0)) throw new Error("invalid-price");
    const baseAtoms = market.baseLotSize * baseLots;
    const quoteAtoms = price * baseLots;
    if (baseAtoms > MAX_TRADE_ATOMS || quoteAtoms > MAX_TRADE_ATOMS) throw new Error("amount-limit");
    // Require both canonical accounts so other wallets can fill the order. The
    // empty projection cannot satisfy the source funding check: an absent
    // source account still fails closed as an insufficient token balance.
    const { ata: source } = await tokenAccount(payer, side === "ask" ? BASE : QUOTE);
    const { account: receiving } = await tokenAccount(payer, side === "ask" ? QUOTE : BASE);
    if (!receiving) {
      // The receiving ATA is created by this transaction; project it so the
      // SDK sees the canonical account without inventing a balance.
      const receivingMint = side === "ask" ? QUOTE : BASE;
      const receivingAta = await deriveAssociatedTokenAddress(payer, receivingMint);
      projections.set(receivingAta, projectedTokenAccount(receivingMint, payer));
    }
    const mint = side === "ask" ? BASE : QUOTE;
    const orderId = needMakerState ? BigInt(0) : onboarding.makerState!.nextOrderId;
    const prepared = await prepareCreateOrder({ rpc: tradeRpc, maker: payer, config, side, price, baseLots });
    if (String(prepared.details.maker) !== wallet || prepared.details.side !== side ||
      prepared.details.price !== price || prepared.details.baseLots !== baseLots ||
      prepared.details.orderId !== orderId || String(prepared.details.depositMint) !== String(mint) ||
      String(prepared.details.sourceTokenAccount) !== String(source)) throw new Error("unexpected-preparation");
    const order = (await deriveOrderPda(MARKET, payer, orderId, PROGRAM)).address;
    const vault = (await deriveVaultPda(order, PROGRAM)).address;
    instructions = prepared.instructions;
    expected = [expectedInstruction(PROGRAM, [
      [payer, S], [MARKET, R], [makerState, W], [mint, R], [source, W], [order, W], [vault, W], [TOKEN, R], [SYSTEM, R],
    ], encodeCreateOrderData({ orderId, side, price, baseLots, expiresAt: null }))];
    review.order = order;
    review.baseAtoms = String(baseAtoms);
    review.quoteAtoms = String(quoteAtoms);
    effects.created.push({ address: order, size: ACCOUNT_SIZES.Order },
      { address: vault, size: TOKEN_ACCOUNT_SIZE, mint, owner: order });
    effects.transfers.push({
      from: source, mint, to: vault, authority: payer, recipient: order,
      atoms: String(side === "ask" ? baseAtoms : quoteAtoms),
    });
  } else {
    const order = intent.operation === "cancel" ? cancelledOrder! : fillOrder!;
    const vault = (await deriveVaultPda(order.address, PROGRAM)).address;
    const mint = order.side === "ask" ? BASE : QUOTE;
    review.order = order.address;
    review.maker = order.maker;
    effects.vault = vault;
    if (intent.operation === "cancel") {
      const { ata: refund } = await tokenAccount(payer, mint);
      const prepared = await prepareCancelOrder({ rpc: tradeRpc, maker: payer, orderAddress: order.address, config });
      instructions = prepared.instructions;
      expected = [expectedInstruction(PROGRAM, [
        [payer, S], [MARKET, R], [makerState, R], [order.address, W], [mint, R], [vault, W], [refund, W], [TOKEN, R],
      ], encodeCancelOrderData({ orderId: order.orderId }))];
      review.refundAtoms = String(prepared.details.refundAmount);
      review.refundMint = mint;
      effects.allEscrowRefund = { from: vault, mint, to: refund, authority: order.address, recipient: payer, atoms: "0" };
    } else {
      if (order.maker === payer) throw new Error("self-fill");
      if (order.side !== intent.side || order.price !== BigInt(intent.price)) throw new Error("stale-order");
      const baseLots = BigInt(intent.lots);
      const baseAtoms = market.baseLotSize * baseLots;
      const quoteAtoms = order.price * baseLots;
      if (baseAtoms > MAX_TRADE_ATOMS || quoteAtoms > MAX_TRADE_ATOMS) throw new Error("amount-limit");
      const escrow = await getOrderVaultBalance(reads, order, market, config);
      if (escrow.balance.state !== 1 || escrow.balance.delegate || escrow.balance.closeAuthority ||
        escrow.balance.amount < escrow.liability) throw new Error("invalid-vault");

      const [takerBase, takerQuote, makerBase, makerQuote] = await Promise.all([
        tokenAccount(payer, BASE), tokenAccount(payer, QUOTE), tokenAccount(order.maker, BASE), tokenAccount(order.maker, QUOTE),
      ]);
      const prepared = await prepareFillOrder({ rpc: tradeRpc, taker: payer, orderAddress: order.address, baseLots, config });
      instructions = prepared.instructions;
      expected = [expectedInstruction(PROGRAM, [
        [payer, S], [MARKET, R], [order.maker, W], [order.address, W], [vault, W], [mint, R],
        [BASE, R], [QUOTE, R], [takerBase.ata, W], [takerQuote.ata, W], [makerBase.ata, W], [makerQuote.ata, W], [TOKEN, R],
      ], encodeFillOrderData({ orderId: order.orderId, baseLots }))];
      review.baseAtoms = String(baseAtoms);
      review.quoteAtoms = String(quoteAtoms);
      const ask = order.side === "ask";
      effects.transfers = [
        { from: ask ? takerQuote.ata : takerBase.ata, to: ask ? makerQuote.ata : makerBase.ata,
          mint: ask ? QUOTE : BASE, authority: payer, recipient: order.maker, atoms: String(ask ? quoteAtoms : baseAtoms) },
        { from: vault, to: ask ? takerBase.ata : takerQuote.ata,
          mint, authority: order.address, recipient: payer, atoms: String(ask ? baseAtoms : quoteAtoms) },
      ];
      effects.allEscrowRefund = {
        from: vault, to: ask ? makerBase.ata : makerQuote.ata, mint,
        authority: order.address, recipient: order.maker, atoms: "0",
      };
    }
  }

  const combined = [...setupInstructions, ...instructions];
  assertTradeInstructions(combined, [...setupPolicy, ...expected]);
  return {
    review: { ...review, fee: "0", rent: "0", sol: "0" }, effects,
    prepared: { instructions: combined, actionInstruction: instructions[0], setupInstructions: [],
      requiredSigners: [payer], details: {}, warnings: [] },
  };
}
