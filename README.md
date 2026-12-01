# DeBro App

DeBro is a decentralized brokerage experience for tokenized assets on Solana, designed to make discovering, monitoring, and trading eligible tokenized equities feel as intuitive as using a traditional broker.

The MVP is a responsive web application with asset discovery, issuer metadata, wallet-linked portfolios, and eventually user-authorized trading. Availability depends on asset, wallet, liquidity, jurisdiction, and transaction safety checks; no asset is guaranteed to be tradable.

**Project status:** Authenticated, read-only brokerage with official xStocks catalog integration on Solana Devnet. Home/Portfolio holdings remain illustrative. Trading and financial execution are disabled.

## Engineering

This private repository is the implementation workspace. Start with [AGENTS.md](AGENTS.md) and [the Brain index](docs/brain/README.md). The current roadmap is in [ROADMAP.md](docs/brain/ROADMAP.md).

- `development`: integration and Devnet development (Jupiter is mocked here).
- `staging`: human-controlled release candidates on Solana Mainnet, with execution disabled by default.
- `main`: human-controlled production releases.

Vercel Git deployments are configured only for `development`, `staging`, and `main`. Agents work through feature PRs to `development`; staging/production releases and environments remain Human Owner controlled.

## Local development

Use Node.js 26 LTS and the committed npm lockfile:

```sh
npm ci
npm run dev
```

The validation commands match CI: `npm run lint`, `npm run typecheck`, `npm test`,
`npm run build`, and `npm audit --audit-level=high`. Tests use Node's built-in test
runner and native TypeScript stripping; no test framework or transpiler is required.
`.mts` utility/test imports use explicit extensions, enabled for typechecking by
`allowImportingTsExtensions` with `noEmit`.

ESLint 10 is supported by Next.js 16.4.6. Its bundled React, import and accessibility
plugins still declare older ESLint peer ranges, as documented in the installed
Next.js ESLint guide. Reproducible installation and lint pass without bypass flags;
`npm ls --all` currently reports those peer-range mismatches. ESLint 9 is EOL.

## Localization foundation

`lib/i18n/catalogs/en.mts` is the English source catalog. Components and metadata
use `getI18n()` and stable `t("home.title")` keys, including accessibility copy.
The launch locale is `en`; unsupported locale requests resolve to English. Locale
routing, detection and a language picker are deferred until another language ships.

To add a language, provide the same keys in a catalog, register it in `catalogs`,
and choose its locale at the `getI18n` boundary. Components keep the same message
keys. `createI18n` supports testing a catalog independently. All registered catalogs
are checked by `npm test` for missing/unknown keys, empty or incorrectly shaped
messages, and invalid plural forms/placeholders. TypeScript rejects unknown keys
and use of plural messages without a count.

Plain messages contain text. Plural messages contain the locale's cardinal
categories plus `other`, each with `{count}`; call
`plural("accessibility.itemCount", count)`. Native `Intl.PluralRules` chooses the
form and formats the count. This deliberately small API does not parse ICU message
syntax or HTML. Missing/invalid translated messages fall back to the full English
message and English plural rules; unknown runtime keys return the catalog's generic
unavailable message. Catalog validation still fails CI for incomplete translations.

Use `number`, `currency`, and `date` for locale-aware display. Currency defaults to
USD; an explicit currency changes formatting only and performs no conversion. Dates
default to UTC for consistent rendering; provide `timeZone` explicitly when needed.
These helpers format values; they do not validate financial inputs.

## Brokerage demo

Open `/` for the login-first broker: Home, Discover, Portfolio
and Asset Detail pages. Privy verifies sessions on the server; configuration and
validation evidence are in [authentication evidence](docs/evidence/privy-auth/README.md).
The broker remains noindex/nofollow.

Canonical application routes are `/`, `/discover`, `/portfolio`, `/assets/[id]`
and `/login`. Temporary `/design-preview` URLs redirect to their canonical
counterparts; unknown paths retain normal 404 behavior.

Discover, global search and Asset Detail read official xStocks v2 metadata through
a typed server adapter. `XSTOCKS_ENVIRONMENT` defaults to `stage` (Owner-selected,
**Solana Devnet**); `development` is an explicit alternative. Other values fail
closed. No API key is required. Overlapping Stage rows are deduplicated by stable issuer ID; conflicting token
identities are omitted without mixing fields.
There is no automatic network or environment fallback.

Exact API mints are checked through read-only Devnet RPC for initialized mint data,
token program and decimals. Loading, stale, unavailable and error states remain
explicit. The Owner-confirmed USD price endpoint supplies optional indicative reference
quotes; source timestamps remain unknown. Quote failures do not block assets. Reviewed TradingView charts remain informational and independent
of execution. Home/Portfolio retain deterministic illustrative holdings/valuations;
no wallet balances, trading or Jupiter integration is enabled.

See [xStocks evidence and API limitations](docs/evidence/xstocks/README.md) for
configuration, cache policy, tests, screenshots and the Stage pagination blocker.
Original approved SVGs remain in `public/brand/`. English catalog keys and native
Intl formatting cover the application.

Screenshots, checks and limitations are in [Phase 2B evidence](docs/evidence/phase-2b-4/README.md).
Repeatable Orca production-browser checks are in `scripts/check-*-browser.mjs`;
each takes the existing browser page ID and expects `npm run start -- --port 3001`.
Unit tests and CI remain independent of Orca and external chart availability.
