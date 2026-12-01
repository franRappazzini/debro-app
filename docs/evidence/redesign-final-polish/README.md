# Redesign Final Polish evidence

Issue: [#130](https://github.com/franRappazzini/debro-app/issues/130).
Draft PR: [#131](https://github.com/franRappazzini/debro-app/pull/131).
Branch: `feat/redesign-final-polish`.

## Verification matrix

| Surface | 1440 | 1280 | 1024 | 768 | 390 | 320 | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Login public state | Browser | Browser | Browser | Browser | Browser | Browser | No horizontal overflow |
| 404 | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Browser | No horizontal overflow |
| Home | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Reuse approved evidence |
| Discover | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Reuse approved evidence |
| Portfolio | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Reuse approved evidence |
| Asset Detail | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Existing evidence | Reuse approved evidence |

The public login and 404 measurements are in [browser-checks.json](browser-checks.json).
Representative captures:

- [Login 1440px](login-1440.png)
- [Login 320px](login-320.png)
- [404 320px](404-320.png)

Existing approved evidence remains valid and is reused from:

- [Application shell](../../evidence/application-shell-redesign/README.md)
- [Home redesign](../../evidence/home-redesign/README.md)
- [Discover redesign](../../evidence/discover-redesign/README.md)
- [Portfolio redesign](../../evidence/portfolio-redesign/README.md)
- [Asset detail redesign](../../evidence/asset-detail-redesign/README.md)
- [Authentication and 404 redesign](../../evidence/auth-404-redesign/README.md)
- [Design system foundation](../../evidence/design-system-foundation/README.md)

## Independent review

- Code/architecture: **APPROVED**; no blocking findings in the current change set.
- UI/UX and accessibility: **APPROVED**; no blocking findings.
- The existing soft-filled selected-state cue remains a documented WCAG non-text contrast limitation. This milestone does not claim full WCAG compliance.

## Quality gates

| Gate | Result |
| --- | --- |
| `npm ci` | Pass |
| `npm run lint` | Pass; no remaining portfolio-test lint warnings |
| `npm run typecheck` | Pass |
| `npm test` | Pass; 204 tests |
| `npm run build` | Pass |
| `npm run test:auth:http` | Pass; 93 offline HTTP checks |
| `DEBRO_AUDIT_CONTEXT=development node scripts/security/audit.mjs` | 12 high findings remain under the approved temporary development exception; expires 2026-12-24 |

## Coverage limitations

- Live Privy/email/OAuth/wallet authentication was not completed.
- No live broker session or production credentials were used.
- No Mainnet or real-wallet execution was attempted.
- Safari/WebKit and physical-keyboard-only browser coverage were unavailable.
