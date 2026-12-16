import test from "node:test";
import assert from "node:assert/strict";
import {
  address, appendTransactionMessageInstructions, blockhash, createTransactionMessage, generateKeyPairSigner,
  getBase58Decoder, getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import { getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction } from "@solana-program/token";
import { submitTransfer, resolveTransferAsset } from "../lib/transactions/transfer-preparation.mts";
import { associatedTokenAddress } from "../lib/transactions/transfer-pipeline.mts";
import type { Portfolio } from "../lib/portfolio/holdings.mts";

const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const usdcProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const destination = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const blockhashValue = "GfVcyD5fWFJ6hRm8bsy7CoVPsLSoJhtJKRJYk8T2VVFN";
const signer = await generateKeyPairSigner();
const wallet = signer.address;
const sourceAta = await associatedTokenAddress(wallet, usdcMint, usdcProgram);
const destinationAta = await associatedTokenAddress(destination, usdcMint, usdcProgram);

const portfolio: Portfolio = {
  cluster: "mainnet", walletCount: 1, positions: [], status: "fresh", fundsStatus: "fresh", positionsStatus: "fresh",
  fetchedAt: 1, walletBalances: [{ address: wallet, solLamports: "1500000000", usdcTotalAtoms: "2500000", usdcAvailableAtoms: "2500000" }],
  tokenAccounts: [{ address: sourceAta, owner: wallet, mint: usdcMint, program: usdcProgram, decimals: 6,
    atoms: "2500000", state: "initialized", isAta: true }],
};

function runtime(options: { fee?: bigint | null | undefined; sent?: string[] } = {}) {
  // An explicitly provided undefined fee models a malformed RPC result.
  const fee = "fee" in options ? options.fee : BigInt(5000);
  const sent = options.sent ?? [];
  return { rpc: {
    getFeeForMessage: () => ({ send: async () => ({ value: fee }) }),
    isBlockhashValid: () => ({ send: async () => ({ value: true }) }),
    // The recipient ATA does not exist yet, so a packet without its create is rejected.
    getAccountInfo: () => ({ send: async () => ({ value: null }) }),
    sendTransaction: (value: string) => ({ send: async () => { sent.push(value); return "signature"; } }),
  }, authorize: async () => ({ userId: "u", sessionId: "s", expiresAt: Number.MAX_SAFE_INTEGER, selectedWallet: wallet }),
    hasHeldReservations: async () => false, readPortfolio: async () => portfolio } as never;
}

async function signedTransfer({ amount = BigInt(1_000_000), includeCreate = true, authority = signer } = {}) {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    value => setTransactionMessageFeePayerSigner(signer, value),
    value => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(blockhashValue), lastValidBlockHeight: BigInt(100) }, value),
    value => appendTransactionMessageInstructions([
      ...(includeCreate ? [getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: address(destinationAta),
        owner: address(destination), mint: address(usdcMint), tokenProgram: address(usdcProgram) })] : []),
      getTransferCheckedInstruction({ source: address(sourceAta), mint: address(usdcMint), destination: address(destinationAta),
        authority, amount, decimals: 6 }, { programAddress: address(usdcProgram) }),
    ], value),
  );
  const signed = await signTransactionMessageWithSigners(message);
  return { encoded: getBase64EncodedWireTransaction(signed), signature: getBase58Decoder().decode(signed.signatures[wallet]!) };
}

const request = (encoded: string, amount = "1") => ({ wallet, assetKey: "usdc", amount, destination, signedTransaction: encoded });

test("a correctly signed packet is validated and broadcast exactly once", async () => {
  const sent: string[] = [];
  const { encoded, signature } = await signedTransfer();
  const result = await submitTransfer(runtime({ sent }), request(encoded));
  assert.equal(result.submitted, true);
  assert.equal(result.signature, signature);
  assert.equal(result.feeLamports, "5000");
  assert.deepEqual(sent, [encoded]);
});

test("a packet moving a different amount is rejected before broadcast", async () => {
  const sent: string[] = [];
  const { encoded } = await signedTransfer({ amount: BigInt(1_000_001) });
  await assert.rejects(submitTransfer(runtime({ sent }), request(encoded)), { message: "changed_transfer" });
  assert.deepEqual(sent, []);
});

test("a packet missing the planned ATA create is rejected before broadcast", async () => {
  const sent: string[] = [];
  const { encoded } = await signedTransfer({ includeCreate: false });
  await assert.rejects(submitTransfer(runtime({ sent }), request(encoded)), { message: "changed_transfer" });
  assert.deepEqual(sent, []);
});

test("the fee ceiling fails closed before broadcast", async () => {
  const sent: string[] = [];
  const { encoded } = await signedTransfer();
  const tooHigh = await submitTransfer(runtime({ fee: BigInt(20_000_000), sent }), request(encoded));
  assert.equal(tooHigh.submitted, false);
  assert.equal(tooHigh.reason, "fee_too_high");
  assert.equal(tooHigh.feeLamports, "20000000");
  assert.deepEqual(sent, []);
  for (const fee of [null, undefined]) {
    const unreadable = await submitTransfer(runtime({ fee, sent }), request(encoded));
    assert.equal(unreadable.submitted, false);
    assert.equal(unreadable.reason, "fee_unavailable");
    assert.deepEqual(sent, []);
  }
});

test("the verified asset read never invents a source account", async () => {
  const asset = await resolveTransferAsset(runtime(), wallet, "usdc");
  assert.deepEqual(asset.sourceAccounts, [{ address: sourceAta, atoms: "2500000" }]);
  await assert.rejects(resolveTransferAsset(runtime(), wallet, "unknown"), { message: "unsupported_asset" });
});
