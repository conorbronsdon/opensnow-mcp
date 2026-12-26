/**
 * Errors shown to the model. Messages are built only from known-safe parts
 * (route, status, the API's own `messages`), never from a URL or a raw fetch
 * error: OpenSnow takes the API key in the query string, so either could leak it.
 */
export type ErrorKind =
  | "missing_key"
  | "invalid_input"
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "server"
  | "timeout"
  | "network"
  | "bad_response";

export class OpenSnowError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "OpenSnowError";
  }

  /** The key itself is the problem, so every other request will fail the same way. */
  get isKeyProblem(): boolean {
    return this.kind === "missing_key" || this.kind === "unauthorized";
  }
}

export const MISSING_KEY_MESSAGE =
  "OPENSNOW_API_KEY is not set. OpenSnow issues API keys to partners only: request one at https://opensnow.com/api/start or hello@opensnow.com, then set OPENSNOW_API_KEY in this MCP server's config. An OpenSnow app or All-Access subscription is not an API key.";

/** Remove the key, raw or URL-encoded, from text the API sent back. */
export function redact(text: string, secret: string): string {
  if (!secret) return text;
  let out = text;
  for (const form of new Set([secret, encodeURIComponent(secret), new URLSearchParams({ k: secret }).toString().slice(2)])) {
    out = out.split(form).join("[redacted]");
  }
  return out;
}
