# Changelog

## 0.1.0 (unreleased)

Initial release.

- `Client` covering every Partner API v1 operation: ping, imports (create /
  get / wait), templates, fill links, submissions (get / download PDF /
  signed pdf-link), webhooks (create / list / delete / test).
- `verifyWebhook` / `constructEvent` / `signWebhookPayload` implementing the
  `X-EDF-Signature` contract: HMAC-SHA256 over the raw body, constant-time
  compare, ±5 minute replay tolerance.
- Typed errors: `AuthenticationError`, `PermissionDeniedError`,
  `NotFoundError`, `PDFPendingError`, `RateLimitError`.
- Zero dependencies (native fetch + node:crypto); TypeScript declarations
  included. Node 20+.
