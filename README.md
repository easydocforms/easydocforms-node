# easydocforms

[![npm version](https://badge.fury.io/js/easydocforms.svg)](https://www.npmjs.com/package/easydocforms)
[![CI](https://github.com/easydocforms/easydocforms-node/actions/workflows/ci.yml/badge.svg)](https://github.com/easydocforms/easydocforms-node/actions/workflows/ci.yml)

The official Node.js SDK for the [EasyDocForms](https://easydocforms.com) Partner API.

EasyDocForms turns a blank PDF intake form into a hosted, mobile-friendly fillable form — and returns the completed, pixel-exact PDF plus structured JSON answers. The API wraps the same document-understanding pipeline EasyDocForms runs in production for healthcare intake: import a blank PDF, wait for the template, mint a hosted fill link, hand it to a patient, then retrieve the results.

**Zero dependencies** — built on native `fetch` and `node:crypto`. TypeScript types included. Node 20+.

- API reference: <https://easydocforms.com/docs/api>

## Install

```sh
npm install easydocforms
```

## Quickstart

API keys are created in the EasyDocForms app under **Settings → Integrations → Partner API** (shown exactly once).

```js
import { Client } from "easydocforms";

const client = new Client(process.env.EASYDOCFORMS_API_KEY);
const pong = await client.ping();
console.log(`org ${pong.org_id}, key ${pong.key_name}, scopes ${pong.scopes}`);
```

## The full loop

```js
// 1. Import a blank PDF (async — resolves immediately).
let importJob = await client.createImport({
  pdfUrl: "https://example.com/new-patient-intake.pdf",
  filename: "new-patient-intake.pdf",
  blankFormAttestation: true, // you attest the PDF is a blank template — no PHI
});

// 2. Wait for processing (typically 1–10 minutes). Imports never fail for
// quality reasons: the template is always created, and review_required tells
// your staff what to double-check in the EasyDocForms editor.
importJob = await client.waitForImport(importJob.import_id);
if (importJob.status === "failed") throw new Error(importJob.error);

// 3. Mint a hosted fill link and hand it to the patient. No EasyDocForms
// account needed on their side.
const link = await client.createFillLink({
  templateId: importJob.template_id,
  externalRef: "visit-8675309", // your correlation id — must not contain PHI
});
console.log("send the patient to:", link.url);

// 4. When the patient submits (see webhooks below), fetch the results.
const submission = await client.getSubmission(submissionId);
submission.answers; // { field_id: value, ... }

import { writeFile } from "node:fs/promises";
await writeFile("completed.pdf", await client.downloadSubmissionPdf(submissionId));

// Or get a ~10-minute signed URL that needs no Authorization header — safe to
// hand to a browser or EMR without embedding your API key.
import { PDFPendingError } from "easydocforms";
try {
  const pdfLink = await client.getSubmissionPdfLink(submissionId);
} catch (error) {
  if (!(error instanceof PDFPendingError)) throw error;
  // frozen artifact not ready yet; use downloadSubmissionPdf instead
}
```

## Webhooks

Register a delivery URL, store the one-time `whsec_*` secret, and verify every delivery's `X-EDF-Signature` header against the **raw** request body:

```js
const result = await client.createWebhook({
  url: "https://your-app.example.com/webhooks/easydocforms",
});
result.secret; // shown only once — store it now
```

```js
import { constructEvent, SIGNATURE_HEADER, SignatureVerificationError } from "easydocforms";

// e.g. in an Express handler mounted with express.raw({ type: "*/*" })
app.post("/webhooks/easydocforms", (req, res) => {
  let event;
  try {
    event = constructEvent({
      payload: req.body, // RAW bytes, before any JSON parsing
      header: req.get(SIGNATURE_HEADER),
      secret: process.env.EASYDOCFORMS_WEBHOOK_SECRET,
    });
  } catch (error) {
    if (error instanceof SignatureVerificationError) return res.sendStatus(400);
    throw error;
  }

  if (event.event === "submission.created") {
    // PHI-minimized: no answers in the payload. Fetch them with your API key
    // via event.data.submission_id.
  }
  res.sendStatus(200); // respond 2xx fast; deliveries are one-shot
});
```

Verification recomputes an HMAC-SHA256 over the raw body, compares in constant time, and rejects timestamps more than 5 minutes from now (configurable via `toleranceSeconds`).

## Error handling

API failures reject with typed subclasses of `APIError`, each carrying `statusCode`, the server's message, and a machine-readable `code` on authorization failures:

| Error | When |
|---|---|
| `AuthenticationError` | 401 — missing, invalid, or revoked key |
| `PermissionDeniedError` | 403 — `code` is `SCOPE_REQUIRED` or `PARTNER_API_NOT_ENABLED` |
| `NotFoundError` | 404 — no such resource in your organization |
| `PDFPendingError` | 409 on `getSubmissionPdfLink` — fall back to `downloadSubmissionPdf` |
| `RateLimitError` | 429 — back off and retry |

The SDK does not retry automatically.

## PHI boundary

- **Imports are blank forms only.** Every import requires `blankFormAttestation: true`, asserting the PDF contains no patient-identifiable information.
- **`externalRef` must never contain PHI.** It is an opaque correlation id echoed on submissions and webhook events.
- **Webhook payloads are PHI-minimized by design** — ids and retrieve URLs, never patient answers. Answers are only available over the authenticated API.

## License

MIT
