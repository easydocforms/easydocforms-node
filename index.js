// Official Node.js SDK for the EasyDocForms Partner API.
//
// EasyDocForms turns a blank PDF intake form into a hosted, mobile-friendly
// fillable form — and returns the completed, pixel-exact PDF plus structured
// JSON answers.
//
// PHI boundary: imports are blank forms only (every import requires
// blankFormAttestation: true), externalRef values must never contain PHI, and
// webhook payloads carry ids and retrieve URLs — never patient answers.
//
// API reference: https://easydocforms.com/docs/api

import { createHmac, timingSafeEqual } from "node:crypto";

export const VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "https://form.easydocforms.com/api/v1";
export const SIGNATURE_HEADER = "X-EDF-Signature";
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Base class for every error this SDK raises. */
export class EasyDocFormsError extends Error {}

/** A webhook delivery failed signature verification. */
export class SignatureVerificationError extends EasyDocFormsError {}

/**
 * An API-level failure: the request reached EasyDocForms and was rejected.
 * Transport failures reject with their ordinary errors instead.
 */
export class APIError extends EasyDocFormsError {
  /** @type {number} */ statusCode;
  /** Machine-readable code on authorization failures: "PARTNER_API_NOT_ENABLED" | "SCOPE_REQUIRED". */
  code;
  hint;
  completedPdfStatus;

  constructor(message, { statusCode, code, hint, completedPdfStatus }) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.hint = hint;
    this.completedPdfStatus = completedPdfStatus;
  }

  /** @internal */
  static fromResponse(statusCode, body) {
    let parsed = {};
    try {
      const candidate = JSON.parse(body);
      if (candidate && typeof candidate === "object") parsed = candidate;
    } catch {
      // non-JSON error body; fall through to the generic message
    }
    const message = parsed.error || `HTTP ${statusCode}`;
    const attrs = {
      statusCode,
      code: parsed.code,
      hint: parsed.hint,
      completedPdfStatus: parsed.completed_pdf_status,
    };
    if (statusCode === 401) return new AuthenticationError(message, attrs);
    if (statusCode === 403) return new PermissionDeniedError(message, attrs);
    if (statusCode === 404) return new NotFoundError(message, attrs);
    if (statusCode === 409 && attrs.completedPdfStatus === "pending") {
      return new PDFPendingError(message, attrs);
    }
    if (statusCode === 429) return new RateLimitError(message, attrs);
    return new APIError(message, attrs);
  }
}

/** 401: missing, invalid, or revoked API key. */
export class AuthenticationError extends APIError {}
/** 403: the key authenticated but lacks the scope, or the org isn't enrolled. */
export class PermissionDeniedError extends APIError {}
/** 404: no such resource in your organization. */
export class NotFoundError extends APIError {}
/** 409 on getSubmissionPdfLink: frozen PDF not ready — fall back to downloadSubmissionPdf. */
export class PDFPendingError extends APIError {}
/** 429: rate limited — back off and retry. */
export class RateLimitError extends APIError {}

const TERMINAL_IMPORT_STATUSES = new Set(["succeeded", "failed"]);

/**
 * Client for the EasyDocForms Partner API. All methods return the API's JSON
 * shapes verbatim (snake_case keys — see https://easydocforms.com/docs/api).
 * API failures reject with typed {@link APIError} subclasses.
 */
export class Client {
  #apiKey;
  #baseUrl;
  #timeoutMs;

  /**
   * @param {string} apiKey An edfk_live_* key, created in the EasyDocForms
   *   app under Settings → Integrations → Partner API (shown exactly once).
   * @param {{ baseUrl?: string, timeoutMs?: number }} [options]
   */
  constructor(apiKey, { baseUrl = DEFAULT_BASE_URL, timeoutMs = 60_000 } = {}) {
    if (!apiKey) throw new TypeError("apiKey is required");
    this.#apiKey = apiKey;
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#timeoutMs = timeoutMs;
  }

  /** Prove the key authenticates; requires no scope. */
  ping() {
    return this.#request("GET", "/ping");
  }

  /**
   * Import a blank PDF (async; scope imports:write). Supply exactly one of
   * pdfUrl (public HTTPS) or pdfBase64. blankFormAttestation must be true:
   * you attest the PDF is a blank template with no patient information (PHI).
   * Resolves immediately with { import_id, status: "queued" }; processing
   * typically takes 1–10 minutes.
   */
  createImport({ filename, blankFormAttestation, pdfUrl, pdfBase64, title }) {
    return this.#request("POST", "/imports", {
      body: {
        pdf_url: pdfUrl,
        pdf_base64: pdfBase64,
        filename,
        title,
        blank_form_attestation: blankFormAttestation,
      },
    });
  }

  /** Poll an import job (scope imports:write). */
  getImport(importId) {
    return this.#request("GET", `/imports/${encodeURIComponent(importId)}`);
  }

  /**
   * Poll getImport until the job reaches a terminal status and return it — a
   * failed import resolves, it does not reject. Rejects after timeoutMs.
   */
  async waitForImport(importId, { pollIntervalMs = 5_000, timeoutMs = 900_000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.getImport(importId);
      if (TERMINAL_IMPORT_STATUSES.has(job.status)) return job;
      if (Date.now() >= deadline) {
        throw new EasyDocFormsError(
          `timed out after ${timeoutMs}ms waiting for import ${importId}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  /** The organization's active templates, newest first (scope templates:read). */
  async listTemplates() {
    return (await this.#request("GET", "/templates")).templates;
  }

  /**
   * Mint a hosted URL where a patient fills the form (scope fill_links:write).
   * externalRef is an opaque correlation id echoed on submissions and
   * webhooks — it must never contain PHI.
   */
  createFillLink({ templateId, expiresInDays, maxResponses, externalRef }) {
    return this.#request("POST", "/fill-links", {
      body: {
        template_id: templateId,
        expires_in_days: expiresInDays,
        max_responses: maxResponses,
        external_ref: externalRef,
      },
    });
  }

  /** A patient submission: structured answers plus fill-link correlation (scope submissions:read). */
  getSubmission(submissionId) {
    return this.#request("GET", `/submissions/${encodeURIComponent(submissionId)}`);
  }

  /**
   * The completed, pixel-exact PDF as a Uint8Array (scope submissions:read).
   * Works even while completed_pdf_status is "pending" (renders on demand).
   */
  downloadSubmissionPdf(submissionId) {
    return this.#request(
      "GET",
      `/submissions/${encodeURIComponent(submissionId)}/pdf`,
      { raw: true },
    );
  }

  /**
   * A time-limited signed URL (~10 minutes) that downloads the completed PDF
   * without any Authorization header (scope submissions:read). Rejects with
   * {@link PDFPendingError} while the frozen artifact isn't ready — fall back
   * to downloadSubmissionPdf.
   */
  getSubmissionPdfLink(submissionId) {
    return this.#request(
      "GET",
      `/submissions/${encodeURIComponent(submissionId)}/pdf-link`,
    );
  }

  /**
   * Register a webhook delivery URL (scope webhooks:manage). The returned
   * secret (whsec_*) is shown exactly once — store it; it verifies the
   * X-EDF-Signature header (see {@link verifyWebhook}). events filters
   * deliveries; omitted or empty = all events.
   */
  createWebhook({ url, events }) {
    return this.#request("POST", "/webhooks", { body: { url, events } });
  }

  /** Active subscriptions, newest first, without secrets (scope webhooks:manage). */
  async listWebhooks() {
    return (await this.#request("GET", "/webhooks")).webhooks;
  }

  /** Deactivate a subscription (scope webhooks:manage). */
  deleteWebhook(webhookId) {
    return this.#request("DELETE", `/webhooks/${encodeURIComponent(webhookId)}`);
  }

  /**
   * Synchronously deliver one signed test event (scope webhooks:manage).
   * Resolves { delivered, status_code } — delivery failure is reported there,
   * not thrown.
   */
  testWebhook(webhookId) {
    return this.#request(
      "POST",
      `/webhooks/${encodeURIComponent(webhookId)}/test`,
    );
  }

  async #request(method, path, { body, raw = false } = {}) {
    const headers = {
      Authorization: `Bearer ${this.#apiKey}`,
      "User-Agent": `easydocforms-node/${VERSION}`,
      Accept: raw ? "application/pdf" : "application/json",
    };
    let payload;
    if (body !== undefined) {
      const compact = Object.fromEntries(
        Object.entries(body).filter(([, value]) => value !== undefined && value !== null),
      );
      payload = JSON.stringify(compact);
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch(this.#baseUrl + path, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    if (!response.ok) {
      throw APIError.fromResponse(response.status, await response.text());
    }
    if (raw) return new Uint8Array(await response.arrayBuffer());
    return response.json();
  }
}

const encoder = new TextEncoder();

function toBytes(payload) {
  return typeof payload === "string" ? encoder.encode(payload) : payload;
}

function computeSignature(secret, timestamp, bodyBytes) {
  const mac = createHmac("sha256", secret);
  mac.update(`${timestamp}.`);
  mac.update(bodyBytes);
  return mac.digest("hex");
}

function parseHeader(header) {
  let timestamp;
  const signatures = [];
  for (const item of String(header ?? "").split(",")) {
    const eq = item.indexOf("=");
    if (eq === -1) continue;
    const key = item.slice(0, eq).trim();
    const value = item.slice(eq + 1);
    if (key === "t") {
      if (!/^\d+$/.test(value)) {
        throw new SignatureVerificationError("malformed timestamp");
      }
      timestamp = Number(value);
    } else if (key === "v1") {
      signatures.push(value);
    }
  }
  if (timestamp === undefined || signatures.length === 0) {
    throw new SignatureVerificationError(`malformed ${SIGNATURE_HEADER} header`);
  }
  return { timestamp, signatures };
}

/**
 * Authenticate a webhook delivery: recompute the HMAC over the RAW request
 * body (before any JSON parsing), compare in constant time, and reject
 * timestamps outside the tolerance (replay window). Returns true or throws
 * {@link SignatureVerificationError}.
 *
 * @param {{ payload: string | Uint8Array, header: string | null | undefined,
 *   secret: string, toleranceSeconds?: number, now?: number }} options
 *   `now` is unix seconds, for tests.
 */
export function verifyWebhook({
  payload,
  header,
  secret,
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
  now,
}) {
  const bodyBytes = toBytes(payload);
  const { timestamp, signatures } = parseHeader(header);
  const expected = Buffer.from(computeSignature(secret, timestamp, bodyBytes), "hex");
  let matched = false;
  for (const signature of signatures) {
    let candidate;
    try {
      candidate = Buffer.from(signature, "hex");
    } catch {
      continue;
    }
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
      matched = true;
    }
  }
  if (!matched) {
    throw new SignatureVerificationError("no v1 signature matches the payload");
  }
  const current = now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(current - timestamp) > toleranceSeconds) {
    throw new SignatureVerificationError(
      `timestamp outside the ${toleranceSeconds}s tolerance`,
    );
  }
  return true;
}

/**
 * Verify a delivery, then parse and return its envelope:
 * { event, timestamp, org_id, data }.
 */
export function constructEvent(options) {
  verifyWebhook(options);
  const bodyBytes = toBytes(options.payload);
  return JSON.parse(Buffer.from(bodyBytes).toString("utf-8"));
}

/**
 * Compute an X-EDF-Signature header value — for building authentic fixtures
 * in your own tests. `timestamp` is unix seconds (defaults to now).
 */
export function signWebhookPayload({ payload, secret, timestamp }) {
  const ts = timestamp ?? Math.floor(Date.now() / 1000);
  return `t=${ts},v1=${computeSignature(secret, ts, toBytes(payload))}`;
}
