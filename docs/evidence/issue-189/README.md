# Issue 189 visual verification

Captured from the actual broker UI in an isolated offline fixture with synthetic Devnet holdings; no live account or funds were used. Discover's CoinGecko response was replaced in the browser with three synthetic market observations because the offline server blocks external requests. The Home market-unavailable panel is an intentional offline failure state.

The `before` screenshots use the same build and fixture with the original token values and row padding restored via a temporary browser stylesheet; they are not a separate checkout. The `after` images use the PR styles. Home's after screenshot shows a hovered position. Mobile screenshots show focused rows. These are visual evidence, not live-market acceptance.

- At 320px, Home, Discover and Portfolio rows measured 8px left and right padding, with no document or row horizontal overflow. Focus on each row had a solid outline; Tab moved between Home rows, and Enter opened the selected asset.
- At 1440px, Portfolio header and corresponding cells had identical column bounds and padding (8px outer edges, 12px internal edges); no document overflow. Enter on the Asset sort button changed the sort to ascending and retained a visible focus outline. Discover uses the same FinancialTable styles and its desktop screenshot shows aligned headers and values.
- Neutral muted text measured 6.10:1 against the primary surface and 5.11:1 against hover; primary text measured 12.91:1 on hover. Focus blue measured 5.74:1 on the primary surface. Existing row hover and focus selectors were retained; Home now uses the shared gray hover token.
- The fixture's market-unavailable state and unavailable values were also displayed without clipping. Screenshots and measurements are not evidence of Mainnet settlement.
