/** Official Node.js SDK for the EasyDocForms Partner API. */

export declare const VERSION: string;
export declare const DEFAULT_BASE_URL: string;
/** HTTP header carrying a webhook delivery's signature. */
export declare const SIGNATURE_HEADER: string;
export declare const DEFAULT_TOLERANCE_SECONDS: number;

export declare class EasyDocFormsError extends Error {}
export declare class SignatureVerificationError extends EasyDocFormsError {}

export declare class APIError extends EasyDocFormsError {
  statusCode: number;
  /** "PARTNER_API_NOT_ENABLED" | "SCOPE_REQUIRED" on authorization failures. */
  code?: string;
  hint?: string;
  completedPdfStatus?: string;
}
export declare class AuthenticationError extends APIError {}
export declare class PermissionDeniedError extends APIError {}
export declare class NotFoundError extends APIError {}
export declare class PDFPendingError extends APIError {}
export declare class RateLimitError extends APIError {}

export interface ClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
}

export interface Ping {
  org_id: string;
  key_name: string;
  scopes: string[];
}

export interface Import {
  import_id: string;
  status: "queued" | "processing" | "succeeded" | "failed";
  filename: string;
  created_at: string;
  updated_at: string;
  template_id?: string;
  page_count?: number;
  field_count?: number;
  detector?: string;
  review_required?: boolean;
  review_reasons?: string[];
  warnings?: string[];
  error?: string;
}

export interface Template {
  template_id: string;
  title: string;
  source_filename: string;
  page_count: number;
  field_count: number;
  detector: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface FillLink {
  fill_link_id: string;
  template_id: string;
  short_code: string;
  url: string;
  created_at: string;
  external_ref?: string;
  expires_at?: string;
  max_responses?: number;
}

export interface Submission {
  submission_id: string;
  submitted_at: string;
  answers: Record<string, unknown>;
  template_id: string;
  completed_pdf_status: "ready" | "pending";
  fill_link_id?: string;
  external_ref?: string;
}

export interface SubmissionPdfLink {
  url: string;
  expires_at: string;
}

export interface Webhook {
  webhook_id: string;
  organizationId: string;
  url: string;
  events: string[];
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WebhookEvent {
  event: string;
  timestamp: string;
  org_id: string;
  data: Record<string, unknown>;
}

export declare class Client {
  constructor(apiKey: string, options?: ClientOptions);
  ping(): Promise<Ping>;
  createImport(params: {
    filename: string;
    blankFormAttestation: boolean;
    pdfUrl?: string;
    pdfBase64?: string;
    title?: string;
  }): Promise<{ import_id: string; status: string }>;
  getImport(importId: string): Promise<Import>;
  waitForImport(
    importId: string,
    options?: { pollIntervalMs?: number; timeoutMs?: number },
  ): Promise<Import>;
  listTemplates(): Promise<Template[]>;
  createFillLink(params: {
    templateId: string;
    expiresInDays?: number;
    maxResponses?: number;
    externalRef?: string;
  }): Promise<FillLink>;
  getSubmission(submissionId: string): Promise<Submission>;
  downloadSubmissionPdf(submissionId: string): Promise<Uint8Array>;
  getSubmissionPdfLink(submissionId: string): Promise<SubmissionPdfLink>;
  createWebhook(params: {
    url: string;
    events?: string[];
  }): Promise<{ webhook: Webhook; secret: string }>;
  listWebhooks(): Promise<Webhook[]>;
  deleteWebhook(webhookId: string): Promise<{ deleted: true; webhook_id: string }>;
  testWebhook(webhookId: string): Promise<{
    delivered: boolean;
    status_code?: number;
    error?: string;
  }>;
}

export declare function verifyWebhook(options: {
  payload: string | Uint8Array;
  header: string | null | undefined;
  secret: string;
  toleranceSeconds?: number;
  /** Unix seconds; for tests. */
  now?: number;
}): true;

export declare function constructEvent(options: {
  payload: string | Uint8Array;
  header: string | null | undefined;
  secret: string;
  toleranceSeconds?: number;
  now?: number;
}): WebhookEvent;

export declare function signWebhookPayload(options: {
  payload: string | Uint8Array;
  secret: string;
  /** Unix seconds; defaults to now. */
  timestamp?: number;
}): string;
