# Application routing migration evidence

## Scope

This evidence covers the canonical route migration for `/`, `/discover`,
`/portfolio`, `/assets/[id]`, `/login`, and temporary legacy
`/design-preview` redirects.

## Verification

Representative browser captures:

- [Canonical login recovery, settled state](canonical-discover-login.png)
- [Legacy Discover login recovery, settled state](legacy-discover-login.png)
- [Login recovery, settled state](login-recovery.png)
- [404 recovery](not-found.png)

Additional route and auth evidence is covered by the offline HTTP suite and unit tests.
