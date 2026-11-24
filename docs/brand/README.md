# Official DeBro brand SVGs

These three files are the **original Human Owner-approved SVG sources**, supplied on 2026-11-24 and documented as the active identity in [Notion — Brand & Design](https://app.notion.com/p/4172e0ba375781fd806cc68d9d688598). They were copied **without SVG source edits**. Do not redraw, optimize, re-trace, or replace their geometry during UI development.

| File | Intended use | viewBox | SHA-256 of original file |
| --- | --- | --- | --- |
| [`debro-icon.svg`](../../public/brand/debro-icon.svg) | Compact brand mark / future favicon and avatar | `0 0 1024 1024` | `2af9e893444443f24c15f6360b82d523889a5c660c6f7515abdca690e8aa16b1` |
| [`debro-logo.svg`](../../public/brand/debro-logo.svg) | Primary horizontal wordmark, navigation and headers | `0 0 2521.63 470.32` | `c2d5ee80bb4f19c6bfab4916b42988eb4edb9cfef72da0662403436df810d131` |
| [`debro-logo-vertical.svg`](../../public/brand/debro-logo-vertical.svg) | Centered or vertical brand compositions | `0 0 772.49 752.19` | `6e9b30df1227e7e3b5b7fcd290317e3192704c7e945d07d4f7c4f5286de10545` |

## Usage

- The originals are **white (`#FFFFFF` / `#FFF`) on transparent backgrounds**, so use them directly on dark backgrounds with adequate contrast.
- The approved institutional navy is `#141B3D`. A navy/monochrome variant may be created **only by changing fill colors**, while preserving all paths, geometry, viewBoxes, composition, proportions and fill rules. Keep the originals unchanged.
- Do not distort, crop or stretch the marks. Verify size and contrast in desktop and mobile UI.
- These files are *assets only*. Replacing the temporary homepage branding, generating favicons and designing other UI belong to the separately reviewed visual phase.
- These SVGs were inspected as static XML: no embedded scripts, external references, or interactive elements.

Check original integrity from the repository root using `sha256sum public/brand/*.svg` (or `shasum -a 256` on macOS).
