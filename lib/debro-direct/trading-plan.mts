import { AccountRole, address, type Address, type Instruction } from "@debro-direct/solana-kit";
import {
  ACCOUNT_SIZES, ASSOCIATED_TOKEN_PROGRAM_ID, DEVNET_DSTOCK_MINT as BASE, DEVNET_DUSDC_MINT as QUOTE,
  DEVNET_MARKET_ADDRESS as MARKET, DEVNET_PROGRAM_ID as PROGRAM, SPL_TOKEN_PROGRAM_ID as TOKEN,
  SYSTEM_PROGRAM_ID as SYSTEM, deriveAssociatedTokenAddress, deriveMakerStatePda, deriveOrderPda,
  deriveVaultPda, encodeCancelOrderData, encodeCreateOrderData, encodeFillOrderData,
  encodeInitializeMakerStateData, getMarket, getOrder, getOrderVaultBalance, getTokenAccountOrNull,
  prepareCancelOrder, prepareCreateOrder, prepareFillOrder, prepareMakerOnboarding, type DeBroRpc,
} from "@debro-direct/sdk";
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

function expectedInstruction(programAddress: Address, accounts: [Address, AccountRole][], data: Uint8Array): Instruction {
  return { programAddress, accounts: accounts.map(([address, role]) => ({ address, role })), data };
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

export async function buildTradePlan(rpc: DeBroRpc, wallet: string, intent: DirectIntent) {
  const payer = address(wallet);
  const makerState = (await deriveMakerStatePda(MARKET, payer, PROGRAM)).address;
  const market = await getMarket(rpc, config);
  const review: Omit<TradeReview, "fee" | "rent" | "sol"> = {
    wallet, intent, maker: wallet, order: null, baseAtoms: null, quoteAtoms: null,
    refundAtoms: null, refundMint: null, setupAccounts: 0, makerState: null,
  };
  const effects: TradeEffects = { created: [], transfers: [] };
  let instructions: readonly Instruction[];
  let expected: readonly Instruction[];

  async function tokenAccount(owner: Address, mint: Address) {
    const ata = await deriveAssociatedTokenAddress(owner, mint);
    const account = await getTokenAccountOrNull(rpc, ata, config);
    if (account && (account.state !== 1 || account.mint !== mint || account.owner !== owner)) {
      throw new Error("invalid-token-account");
    }
    return { ata, account };
  }

  if (intent.operation === "setup") {
    const setup = await prepareMakerOnboarding({ rpc, maker: payer, config });
    instructions = setup.instructions;
    const policy: Instruction[] = [];
    if (!setup.makerState) {
      policy.push(expectedInstruction(PROGRAM, [[payer, S], [MARKET, R], [makerState, W], [SYSTEM, R]], encodeInitializeMakerStateData()));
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
    expected = policy;
  } else if (intent.operation === "create") {
    const { side } = intent;
    const price = BigInt(intent.price);
    const baseLots = BigInt(intent.lots);
    const baseAtoms = market.baseLotSize * baseLots;
    const quoteAtoms = price * baseLots;
    if (baseAtoms > MAX_TRADE_ATOMS || quoteAtoms > MAX_TRADE_ATOMS) throw new Error("amount-limit");
    // Require both canonical accounts so other wallets can fill the order.
    const { ata: source, account: funds } = await tokenAccount(payer, side === "ask" ? BASE : QUOTE);
    const { account: receiving } = await tokenAccount(payer, side === "ask" ? QUOTE : BASE);
    if (!receiving || !funds) throw new Error("setup-required");
    const mint = side === "ask" ? BASE : QUOTE;
    const prepared = await prepareCreateOrder({ rpc, maker: payer, config, side, price, baseLots });
    const orderId = prepared.details.orderId;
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
    const order = await getOrder(rpc, address(intent.order), config);
    const vault = (await deriveVaultPda(order.address, PROGRAM)).address;
    const mint = order.side === "ask" ? BASE : QUOTE;
    review.order = order.address;
    review.maker = order.maker;
    effects.vault = vault;
    if (intent.operation === "cancel") {
      if (order.maker !== payer) throw new Error("not-order-owner");
      const { ata: refund, account } = await tokenAccount(payer, mint);
      if (!account) throw new Error("setup-required");
      const prepared = await prepareCancelOrder({ rpc, maker: payer, orderAddress: order.address, config });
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
      const escrow = await getOrderVaultBalance(rpc, order, market, config);
      if (escrow.balance.state !== 1 || escrow.balance.delegate || escrow.balance.closeAuthority ||
        escrow.balance.amount < escrow.liability) throw new Error("invalid-vault");

      const [takerBase, takerQuote, makerBase, makerQuote] = await Promise.all([
        tokenAccount(payer, BASE), tokenAccount(payer, QUOTE), tokenAccount(order.maker, BASE), tokenAccount(order.maker, QUOTE),
      ]);
      const prepared = await prepareFillOrder({ rpc, taker: payer, orderAddress: order.address, baseLots, config });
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

  assertTradeInstructions(instructions, expected);
  return {
    review, effects,
    prepared: { instructions, actionInstruction: instructions[0], setupInstructions: [],
      requiredSigners: [payer], details: {}, warnings: [] },
  };
}
