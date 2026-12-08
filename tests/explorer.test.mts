import assert from "node:assert/strict";
import test from "node:test";
import { positionAccounts, tokenAccountExplorerUrl, tokenProgramKind, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../lib/portfolio/explorer.mts";

const wallet = "11111111111111111111111111111111";
const otherWallet = "So11111111111111111111111111111111111111112";
const mint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
const ata = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const legacy = "6QN8b6mHuwL2rL1Sr4uk1akzmmb99xLqJbLd9xHozP1c";
const second = "7YttLkHDoNj9wyDur5Lr6Xm1nCmnxMzcZFn2rM5bY3kr";

test("Explorer URLs are cluster-explicit and never built from invalid addresses", () => {
  assert.equal(tokenAccountExplorerUrl(ata, "mainnet"), `https://explorer.solana.com/account/${ata}`);
  assert.equal(tokenAccountExplorerUrl(ata, "devnet"), `https://explorer.solana.com/account/${ata}?cluster=devnet`);
  for (const invalid of ["", "ata", "0OIl", `${ata}?cluster=testnet`, `<script>${ata}</script>`]) {
    assert.equal(tokenAccountExplorerUrl(invalid, "mainnet"), null, invalid);
  }
});

test("Token program identity distinguishes SPL Token and Token-2022", () => {
  assert.equal(tokenProgramKind(TOKEN_PROGRAM_ID), "spl-token");
  assert.equal(tokenProgramKind(TOKEN_2022_PROGRAM_ID), "token-2022");
  assert.equal(tokenProgramKind("unknown-program"), "unknown");
});

test("Position accounts keep only the exact mint and verified wallet owners", () => {
  const accounts = [
    { address: ata, owner: wallet, mint, program: TOKEN_2022_PROGRAM_ID, state: "initialized" as const, isAta: true },
    { address: second, owner: wallet, mint, program: TOKEN_2022_PROGRAM_ID, state: "frozen" as const },
    { address: legacy, owner: otherWallet, mint, program: TOKEN_2022_PROGRAM_ID, state: "initialized" as const },
    { address: "8YttLkHDoNj9wyDur5Lr6Xm1nCmnxMzcZFn2rM5bY3ks", owner: wallet, mint: "other-mint", program: TOKEN_2022_PROGRAM_ID, state: "initialized" as const },
  ];
  const result = positionAccounts(accounts, [wallet], mint);
  assert.deepEqual(result.map(account => account.address), [ata, second]);
  assert.equal(result[0].isAta, true);
  // Unknown ATA status stays unknown instead of being asserted either way.
  assert.equal("isAta" in result[1], false);
});

test("An ATA is listed first but never replaces non-ATA accounts, and duplicates collapse", () => {
  const accounts = [
    { address: second, owner: wallet, mint, program: TOKEN_PROGRAM_ID, state: "initialized" as const, isAta: false },
    { address: ata, owner: wallet, mint, program: TOKEN_PROGRAM_ID, state: "initialized" as const, isAta: true },
    { address: second, owner: wallet, mint, program: TOKEN_PROGRAM_ID, state: "initialized" as const, isAta: false },
  ];
  assert.deepEqual(positionAccounts(accounts, [wallet], mint).map(account => [account.address, account.isAta]),
    [[ata, true], [second, false]]);
});

test("No verified wallet set, mint or evidence yields no links", () => {
  const accounts = [{ address: ata, owner: wallet, mint, program: TOKEN_2022_PROGRAM_ID, state: "initialized" as const, isAta: true }];
  assert.deepEqual(positionAccounts(accounts, [], mint), []);
  assert.deepEqual(positionAccounts(accounts, [otherWallet], mint), []);
  assert.deepEqual(positionAccounts(accounts, [wallet], null), []);
  assert.deepEqual(positionAccounts(undefined, [wallet], mint), []);
});
