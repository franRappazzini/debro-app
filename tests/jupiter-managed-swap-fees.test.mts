import assert from "node:assert/strict";
import { test } from "node:test";
import { address } from "@solana/kit";
import { JUPITER_SWAP_PROGRAM, readManagedSwapIntent } from "../lib/transactions/jupiter-managed-swap.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";

const taker = address("11111111111111111111111111111112");
const input = {
  ata: address("11111111111111111111111111111113"),
  mint: address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"),
  tokenProgram: tokenPrograms[0],
  decimals: 6,
};
const output = {
  ata: address("11111111111111111111111111111114"),
  mint: address("XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp"),
  tokenProgram: tokenPrograms[1],
  decimals: 6,
};
const eventAuthority = address("D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf");
const auxiliary = address("11111111111111111111111111111115");

// Exact Metis V2 instruction data from the reproduced 1 USDC gasless order.
const reproducedInstructionData = Buffer.from(
  "bb64facc31c4af1440420f0000000000c73e0400000000006400cc010000010000002f000010270001",
  "hex",
);

function instruction(data: Uint8Array) {
  return {
    program: JUPITER_SWAP_PROGRAM,
    data,
    accounts: [
      { address: taker, signer: true, writable: true },
      { address: input.ata, signer: false, writable: true },
      { address: output.ata, signer: false, writable: true },
      { address: input.mint, signer: false, writable: false },
      { address: output.mint, signer: false, writable: false },
      { address: input.tokenProgram, signer: false, writable: false },
      { address: output.tokenProgram, signer: false, writable: false },
      { address: auxiliary, signer: false, writable: false },
      { address: eventAuthority, signer: false, writable: false },
      { address: JUPITER_SWAP_PROGRAM, signer: false, writable: false },
    ],
  };
}

function terms({
  feeBps = 460,
  platformFeeBps = 10,
  feeMint = input.mint,
  outputAtoms = "278215",
  minimumOutputAtoms = "275432",
}: {
  feeBps?: number;
  platformFeeBps?: number;
  feeMint?: string;
  outputAtoms?: string;
  minimumOutputAtoms?: string;
} = {}) {
  return {
    taker,
    input,
    output,
    inputAtoms: "1000000",
    outputAtoms,
    minimumOutputAtoms,
    slippageBps: 100,
    feeBps,
    platformFeeBps,
    feeMint,
    signatureFee: 10_000,
    priorityFee: 582,
    rentPayer: null,
  } satisfies Parameters<typeof readManagedSwapIntent>[1];
}

test("accepts reproduced gasless Metis total fee while keeping platform fee separate", () => {
  const decoded = readManagedSwapIntent(instruction(reproducedInstructionData), terms());
  assert.equal(decoded.instructionFeeBps, 460);
  assert.equal(decoded.minimumOutputAtoms, "275432");
});

test("accepts an ordinary Metis order when total and platform fee rates are equal", () => {
  const ordinaryData = Buffer.from(reproducedInstructionData);
  ordinaryData.writeUInt16LE(10, 26);
  const decoded = readManagedSwapIntent(instruction(ordinaryData), terms({ feeBps: 10 }));
  assert.equal(decoded.instructionFeeBps, 10);
});

test("rejects a Metis instruction fee that differs from the authorized total fee", () => {
  const mismatchedData = Buffer.from(reproducedInstructionData);
  mismatchedData.writeUInt16LE(450, 26);
  assert.throws(() => readManagedSwapIntent(instruction(mismatchedData), terms()), /unverified-managed-swap-bounds/u);
});

test("output-mint fees reduce the net floor by platform fee only", () => {
  const decoded = readManagedSwapIntent(instruction(reproducedInstructionData), terms({
    feeMint: output.mint,
    outputAtoms: "277937",
    minimumOutputAtoms: "275000",
  }));
  assert.equal(decoded.instructionFeeBps, 460);
  assert.equal(decoded.minimumOutputAtoms, "275157");
});
