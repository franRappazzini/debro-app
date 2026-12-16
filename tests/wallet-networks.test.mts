import test from "node:test";
import assert from "node:assert/strict";
import { activeWalletNetwork, walletNetworks } from "../lib/portfolio/networks.mts";

test("wallet networks pin distinct Circle mints and genesis hashes; only Devnet is active", () => {
  assert.equal(activeWalletNetwork.cluster, "devnet");
  assert.equal(walletNetworks.devnet.genesis, "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG");
  assert.equal(walletNetworks.mainnet.genesis, "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
  assert.notEqual(walletNetworks.devnet.usdcMint, walletNetworks.mainnet.usdcMint);
  assert.equal(walletNetworks.devnet.usdcDecimals, 6);
  assert.equal(walletNetworks.mainnet.usdcDecimals, 6);
});
