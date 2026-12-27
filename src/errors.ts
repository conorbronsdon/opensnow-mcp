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
  "OPENSNOW_API_KEY is not set. OpenSnow issues API keys to partners only: request one at https://opensnow.com/api/start or hello@opensnow.com, then set OPENSNOW_API_KEY in this MCP server's config. To try the server without a key, start it with --demo, which uses made-up data.";

/**
 * Remove the key from text the API sent back. Each character matches raw or
 * percent-encoded, in either case and encoded more than once, and a space also
 * matches "+", so no mix of encodings gets through.
 */
export function redact(text: string, secret: string): string {
  if (!secret) return text;
  const pattern = [...secret].map((character) => {
    const raw = character.replace(/[^0-9A-Za-z]/gu, (symbol) => `\\u{${symbol.codePointAt(0)!.toString(16)}}`);
    const encoded = [...new TextEncoder().encode(character)].map((byte) => `%(?:25)*${anyCase(byte.toString(16).padStart(2, "0"))}`).join("");
    return `(?:${raw}|${encoded}${character === " " ? "|\\u{2b}" : ""})`;
  });
  return text.replace(new RegExp(pattern.join(""), "gu"), "[redacted]");
}

const anyCase = (hex: string) => hex.replace(/[a-f]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
