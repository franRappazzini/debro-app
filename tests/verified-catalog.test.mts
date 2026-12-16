import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { DemoAsset } from "../app/broker/broker-data.mts";
import { readDiscoverState, selectDiscoverPage } from "../app/broker/table-data.mts";
import issuerEvidence from "../lib/market-data/issuer-classification.snapshot.json" with { type: "json" };
import registry from "../lib/market-data/verified-assets.snapshot.json" with { type: "json" };
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { buildVerifiedCatalog, verifiedCatalog } from "../lib/market-data/verified-catalog.mts";
import { verifiedCatalogParityReport } from "../scripts/report-verified-catalog.mts";

test("the inactive catalog preserves every exact verified identity and omits market-provider IDs", () => {
  assert.equal(verifiedCatalog.length, 108);
  assert.equal(new Set(issuerEvidence.map(row => row.mint)).size, 108);
  const before = new Map(verifiedAssets.map(asset => [asset.mint, asset]));
  for (const asset of verifiedCatalog) {
    const old = before.get(asset.mint);
    assert.ok(old);
    for (const field of ["assetId", "symbol", "name", "underlyingSymbol", "underlyingIsin",
      "decimals", "tokenProgram", "identitySource"] as const) {
      assert.equal(asset[field], old[field]);
    }
    const identity = registry.find(row => row.mint === asset.mint);
    assert.ok(identity);
    assert.equal(asset.issuerId, identity.issuerId);
    assert.equal(asset.tokenIsin, identity.tokenIsin);
    assert.equal(asset.verifiedAt, identity.verifiedAt);
    assert.equal(asset.admission, "verified-registry");
    assert.equal(asset.network, "solana-mainnet");
    assert.equal("coinGeckoId" in asset, false);
    assert.equal("rwaId" in asset, false);
  }
  assert.equal(verifiedAssets.filter(asset => asset.rwaId).length, 107);
  assert.equal(verifiedCatalog.filter(asset => asset.classificationStatus === "verified").length, 108);
  assert.equal(verifiedCatalog.find(asset => asset.assetId === "sheinx")?.classification, "stock");
  assert.equal(verifiedAssets.find(asset => asset.assetId === "sheinx")?.classification, "unknown");
});

test("the two reviewed Final Terms match the exact registry identity and establish stock exposure", () => {
  const reviewed = [
    {
      assetId: "openx",
      issuerId: "6c041cdb-afa7-499b-aa9e-f1e5396fed03",
      mint: "XsGtpmjhmC8kyjVSWL4VicGu36ceq9u55PTgF8bhGv6",
      tokenIsin: "CH1473120991",
      underlyingIsin: "US6837121036",
      descriptiveIsin: "US68371M1077",
    },
    {
      assetId: "tonxx",
      issuerId: "5af6f4fd-9b22-4ea8-8db8-9fe461390eed",
      mint: "XscE4GUcsYhcyZu5ATiGUMmhxYa1D5fwbpJw4K6K4dp",
      tokenIsin: "CH1173294211",
      underlyingIsin: "US92337U3023",
      descriptiveIsin: "US92337U2033",
    },
  ];

  for (const { descriptiveIsin, ...identity } of reviewed) {
    const asset = verifiedCatalog.find(row => row.mint === identity.mint);
    const evidence = issuerEvidence.find(row => row.mint === identity.mint);
    assert.ok(asset);
    assert.ok(evidence);
    for (const field of ["assetId", "issuerId", "mint", "tokenIsin", "underlyingIsin"] as const) {
      assert.equal(asset[field], identity[field]);
    }
    assert.equal(asset.classificationStatus, "verified");
    assert.equal(asset.classification, "stock");
    assert.match(evidence.source, new RegExp(`/UPI/${identity.tokenIsin}/BF%20Final%20Terms`));
    const [conflict] = buildVerifiedCatalog([asset], [{ ...evidence, underlyingIsin: descriptiveIsin }]);
    assert.equal(conflict.classificationStatus, "conflicting");
    assert.equal(conflict.classification, "unknown");
  }
});

test("the parity report and Discover filter coverage preserve current classifications", () => {
  const report = verifiedCatalogParityReport();
  assert.equal(report, readFileSync(new URL("../docs/evidence/verified-asset-catalog/parity.tsv", import.meta.url), "utf8"));
  const [, ...rows] = report.trimEnd().split("\n");
  const active = verifiedAssets.map((asset): DemoAsset => ({
    id: asset.assetId, ticker: asset.symbol, name: asset.name, underlying: asset.underlyingSymbol,
    type: asset.classification === "unknown" ? null : asset.classification,
    exchange: "Solana", logo: null, priceUsd: null, change: null,
  }));
  const byId = new Map(active.map(asset => [asset.id, asset]));
  const preserved = rows.map((row): DemoAsset => {
    const [, , assetId, , , , , before, after] = row.split("\t");
    const asset = byId.get(assetId);
    assert.ok(asset);
    assert.equal(before, after);
    assert.ok(after === "stock" || after === "etf" || after === "unknown");
    return { ...asset, type: after === "unknown" ? null : after };
  });
  for (const [category, total] of [["all", 108], ["stock", 90], ["etf", 17]] as const) {
    const state = readDiscoverState(new URLSearchParams({ category }));
    const first = selectDiscoverPage(state, active);
    assert.equal(first.total, total);
    for (let page = 1; page <= first.pages; page++) {
      assert.deepEqual(selectDiscoverPage({ ...state, page }, preserved), selectDiscoverPage({ ...state, page }, active));
    }
  }
  const candidate = verifiedCatalog.map((asset): DemoAsset => {
    const current = byId.get(asset.assetId);
    assert.ok(current);
    return { ...current, type: asset.classification === "unknown" ? null : asset.classification };
  });
  for (const [category, total] of [["all", 108], ["stock", 91], ["etf", 17]] as const) {
    const state = readDiscoverState(new URLSearchParams({ category }));
    assert.equal(selectDiscoverPage(state, candidate).total, total);
  }
});

const apple = registry[0];
const abbvie = registry[1];
const appleEvidence = issuerEvidence.find(row => row.mint === apple.mint)!;

test("duplicate verified mints and IDs fail closed, while a shared ticker carries no identity or class", () => {
  assert.throws(() => buildVerifiedCatalog([apple, { ...abbvie, mint: apple.mint }], []), /duplicate/);
  assert.throws(() => buildVerifiedCatalog([apple, { ...abbvie, assetId: apple.assetId }], []), /duplicate/);
  const rows = buildVerifiedCatalog([apple, { ...abbvie, symbol: apple.symbol }], [appleEvidence]);
  assert.equal(rows[0].classification, "stock");
  assert.equal(rows[1].classification, "unknown");
  assert.equal(rows[1].classificationStatus, "missing");
});

test("classification never expands admission or joins across networks, mints or inconsistent ISINs", () => {
  const wrongNetwork = { ...appleEvidence, network: "solana-devnet" };
  const wrongMint = { ...appleEvidence, mint: abbvie.mint };
  const [unclassified] = buildVerifiedCatalog([apple], [wrongNetwork, wrongMint]);
  assert.equal(unclassified.classificationStatus, "missing");
  for (const evidence of [
    { ...appleEvidence, tokenIsin: abbvie.tokenIsin },
    { ...appleEvidence, underlyingIsin: abbvie.underlyingIsin },
    { ...appleEvidence, classification: "" },
    { ...appleEvidence, source: "" },
  ]) {
    const [row] = buildVerifiedCatalog([apple], [appleEvidence, evidence]);
    assert.equal(row.classification, "unknown");
    assert.equal(row.classificationStatus, "conflicting");
  }
});

test("generation is independent of input order and identical duplicate evidence carries no extra weight", () => {
  assert.deepEqual(buildVerifiedCatalog([...registry].reverse(), [...issuerEvidence].reverse()), verifiedCatalog);
  const another = { ...appleEvidence, source: "https://www.apple.com/investor/" };
  const [asset] = buildVerifiedCatalog([apple], [another, appleEvidence, appleEvidence]);
  assert.deepEqual(asset.classificationSources, [appleEvidence.source, another.source]);
  const [conflicting] = buildVerifiedCatalog([apple], [appleEvidence, { ...another, classification: "etf" }]);
  assert.equal(conflicting.classification, "unknown");
  assert.equal(conflicting.classificationStatus, "conflicting");
});
