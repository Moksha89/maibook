/**
 * Typed WhatsApp errors. Every failure is classified so the outbox knows whether to retry.
 * Meta error codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
export type ErrorKind =
  | "rate_limit" // 429, 4, 80007, 130429, 131048, 131056: back off and retry
  | "transient" // 5xx, 1, 2, 131000, 133004, network/timeouts: retry with backoff
  | "window" // 131047: outside the 24h customer-service window, needs a template
  | "auth" // 190, 0, 10, 200..299, 401/403: token or permission problem, do not retry
  | "permanent" // bad recipient, bad parameters, template missing, media problems
  | "config"; // module not configured

export class WhatsAppError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly details: { httpStatus?: number; code?: number; subcode?: number; title?: string; fbtraceId?: string; retryAfterMs?: number } = {},
  ) {
    super(message);
    this.name = "WhatsAppError";
  }
  get retryable() { return this.kind === "rate_limit" || this.kind === "transient"; }
}

const RATE_CODES = new Set([4, 80007, 130429, 131048, 131056]);
const TRANSIENT_CODES = new Set([1, 2, 131000, 131016, 133004]);
const AUTH_CODES = new Set([0, 3, 10, 190]);

interface GraphErrorBody { error?: { message?: string; type?: string; code?: number; error_subcode?: number; error_data?: { details?: string }; error_user_title?: string; fbtrace_id?: string } }

function retryAfterMs(header?: string | null) {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

/** Classify a Graph API error response into a WhatsAppError. */
export function classifyGraphError(httpStatus: number, body: unknown, retryAfterHeader?: string | null): WhatsAppError {
  const error = (body as GraphErrorBody | null)?.error;
  const code = typeof error?.code === "number" ? error.code : undefined;
  const detail = error?.error_data?.details;
  const message = [error?.message || `Graph API returned ${httpStatus}`, detail].filter(Boolean).join(": ");
  const details = { httpStatus, code, subcode: error?.error_subcode, title: error?.error_user_title, fbtraceId: error?.fbtrace_id, retryAfterMs: retryAfterMs(retryAfterHeader) };
  let kind: ErrorKind;
  if (code === 131047) kind = "window";
  else if (httpStatus === 429 || (code !== undefined && RATE_CODES.has(code))) kind = "rate_limit";
  else if (code !== undefined && AUTH_CODES.has(code) || (code !== undefined && code >= 200 && code <= 299) || httpStatus === 401 || httpStatus === 403) kind = "auth";
  else if (httpStatus >= 500 || (code !== undefined && TRANSIENT_CODES.has(code))) kind = "transient";
  else kind = "permanent";
  return new WhatsAppError(message.slice(0, 1000), kind, details);
}

/** Network failures, aborts and timeouts are retryable. */
export function classifyThrown(error: unknown): WhatsAppError {
  if (error instanceof WhatsAppError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new WhatsAppError(message.slice(0, 1000) || "Unknown WhatsApp error", "transient");
}

/** Exponential backoff with full jitter. Rate limits use Retry-After when Meta sends one. */
export function retryDelayMs(attempt: number, error: WhatsAppError, random: () => number = Math.random) {
  if (error.details.retryAfterMs !== undefined) return Math.min(error.details.retryAfterMs, 60 * 60_000);
  const base = error.kind === "rate_limit" ? 30_000 : 5_000;
  const cap = 30 * 60_000;
  const ceiling = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}
