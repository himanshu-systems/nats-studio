/**
 * The Publisher's message model, without React: the draft a developer edits
 * and the exact message each send puts on the wire. The view previews
 * message 1 with the same functions the send uses, so what it shows is what
 * is sent.
 */
import {
  BodyFormat,
  ErrorCode,
  NatsStudioError,
  PayloadEncoding,
  type MessageHeader,
  type MessageView,
  type SavedRequestDto,
  type StreamInfoDto,
  type SubjectPermissionDto,
} from "@bindings";
import { shellQuote } from "../connections/profileText";
import { JsonSyntax, lineCol, parse, parseExact, prettifyJson, tokenize, type JsonNode, type Tok } from "../../lib/json";
import { subjectMatches } from "../../lib/subjectSuggest";
import { b64ToBytes, bytesToBase64, encodeMsgpack, encodeProtoWire, headersToRaw } from "./message";

export interface Var {
  name: string;
  value: string;
}

export interface Draft {
  subject: string;
  /** The body as typed, with `{{placeholders}}`. */
  body: string;
  format: BodyFormat;
  /** `Key: Value` per line; values may use placeholders. */
  headers: string;
  vars: Var[];
  /** Messages per send; `{{seq}}` numbers them. */
  count: number;
  replyTo: string;
  /** Send each message as a request and wait for the stream that stores it to confirm. */
  confirm: boolean;
  /** Add a Content-Type header naming the body format, unless the headers set one. */
  contentType: boolean;
}

export const MAX_COUNT = 10_000;

export const DEFAULT_DRAFT: Draft = {
  subject: "demo.subject",
  body: '{\n  "id": "{{uuid}}",\n  "n": {{seq}},\n  "at": "{{timestamp}}"\n}',
  format: BodyFormat.Json,
  headers: "",
  vars: [],
  count: 1,
  replyTo: "",
  confirm: false,
  contentType: true,
};

export const FORMATS: { value: BodyFormat; label: string; hint?: string }[] = [
  { value: BodyFormat.Json, label: "JSON" },
  { value: BodyFormat.Text, label: "Text" },
  { value: BodyFormat.Msgpack, label: "MessagePack", hint: "written as JSON" },
  { value: BodyFormat.Proto, label: "Protobuf", hint: "written as JSON" },
  { value: BodyFormat.Hex, label: "Hex", hint: "binary" },
  { value: BodyFormat.Base64, label: "Base64", hint: "binary" },
];

/** Content-Type each format announces; raw binary announces none. */
export const CONTENT_TYPE: Partial<Record<BodyFormat, string>> = {
  [BodyFormat.Json]: "application/json",
  [BodyFormat.Text]: "text/plain",
  [BodyFormat.Msgpack]: "application/msgpack",
  [BodyFormat.Proto]: "application/protobuf",
};

/** Formats whose body is typed as JSON. */
export const isJsonFormat = (f: BodyFormat): boolean =>
  f === BodyFormat.Json || f === BodyFormat.Msgpack || f === BodyFormat.Proto;

export const clampCount = (n: number): number => Math.max(1, Math.min(MAX_COUNT, Math.floor(n) || 1));

// --- placeholders ------------------------------------------------------------------

export const BUILTINS: { name: string; about: string }[] = [
  { name: "uuid", about: "A random UUID" },
  { name: "seq", about: "The message's number in this send: 1, 2, 3…" },
  { name: "timestamp", about: "When it was sent, ISO 8601 in UTC" },
  { name: "epoch", about: "When it was sent, in milliseconds since 1970" },
  { name: "random", about: "A random whole number from 0 to 999,999,999" },
];
const BUILTIN = new Set(BUILTINS.map((b) => b.name));
export const isBuiltin = (name: string): boolean => BUILTIN.has(name);

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/**
 * Placeholder values for one message. A name has the same value everywhere
 * in that message (a `{{uuid}}` in the body and in a header match) and a new
 * one in the next message. Built-ins win over a variable of the same name.
 */
export function messageValues(vars: Var[], seq: number, now: Date = new Date()): (name: string) => string {
  const user = new Map<string, string>();
  for (const v of vars) if (v.name.trim() !== "") user.set(v.name.trim(), v.value);
  const cache = new Map<string, string>();
  return (name) => {
    const hit = cache.get(name);
    if (hit !== undefined) return hit;
    let v: string;
    switch (name) {
      case "uuid":
        v = crypto.randomUUID();
        break;
      case "seq":
        v = String(seq);
        break;
      case "timestamp":
        v = now.toISOString();
        break;
      case "epoch":
        v = String(now.getTime());
        break;
      case "random":
        // 0 .. 999 999 999, from the platform CSPRNG.
        v = String(Math.floor((crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32) * 1_000_000_000));
        break;
      default:
        v = user.get(name) ?? "";
    }
    cache.set(name, v);
    return v;
  };
}

export function fill(text: string, value: (name: string) => string): string {
  return text.replace(PLACEHOLDER, (_, name: string) => value(name));
}

/** Placeholder names used in the texts, in order of first use. */
export function placeholdersIn(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(PLACEHOLDER)) seen.add(m[1]!);
  return [...seen];
}

/** Placeholders that are neither built in nor a variable: each would be sent as nothing. */
export function undefinedPlaceholders(d: Pick<Draft, "body" | "headers" | "vars">): string[] {
  const defined = new Set(d.vars.map((v) => v.name.trim()).filter(Boolean));
  return placeholdersIn(d.body, d.headers).filter((n) => !BUILTIN.has(n) && !defined.has(n));
}

/** Whether messages differ from one another (and from the preview of message 1). */
export function variesPerMessage(d: Pick<Draft, "body" | "headers">): boolean {
  return placeholdersIn(d.body, d.headers).some((n) => BUILTIN.has(n));
}

// --- JSON, placeholders allowed ------------------------------------------------------

export { prettifyJson };

export type JsonCheck = { ok: true } | { ok: false; message: string; line?: number; column?: number };

function check(src: string): { tree: JsonNode; toks: Tok[] } | JsonCheck {
  try {
    const toks = tokenize(src);
    return { tree: parse(toks, src.length), toks };
  } catch (e) {
    if (e instanceof JsonSyntax) return { ok: false, message: e.message, ...lineCol(src, e.at) };
    throw e;
  }
}

/**
 * Whether a JSON body is valid as typed and once filled in. The template is
 * checked with placeholders standing for values, so a problem's line and
 * column point into the editor. Then each placeholder outside quotes must
 * fill in as a JSON value (a bare `{{uuid}}` doesn't), and the whole of
 * message 1 must parse (a variable's quote can break a string).
 */
export function checkJsonBody(body: string, value: (name: string) => string): JsonCheck {
  if (body.trim() === "") return { ok: false, message: "The body is empty, and an empty message isn't JSON." };
  const t = check(body);
  if (!("tree" in t)) return t;
  for (const tok of t.toks) {
    if (tok.kind !== "placeholder") continue;
    const filled = fill(tok.text, value);
    const ok = filled.trim() !== "" && "tree" in check(filled);
    if (!ok) {
      const where = lineCol(body, tok.at);
      const got = filled.trim() === "" ? "nothing" : "text that isn't a JSON value";
      return { ok: false, message: `${tok.text} is outside quotes and fills in as ${got}: put it in quotes, "${tok.text}"`, ...where };
    }
  }
  const rendered = fill(body, value);
  const r = check(rendered);
  if (!("tree" in r)) {
    return { ok: false, message: `Once placeholders are filled in, message 1 isn't JSON: ${r.ok ? "" : r.message}. Check your variables' values.` };
  }
  return { ok: true };
}

// --- subject -----------------------------------------------------------------------

/** Why a subject can't be published to, or null. `what` names it in the message. */
export function publishSubjectError(raw: string, what = "subject"): string | null {
  const s = raw.trim();
  if (s === "") return `Enter a ${what}.`;
  if (s.includes("{{")) return "Placeholders work in the body and in header values, not in subjects.";
  if (/\s/.test(s)) return `A ${what} can't contain spaces.`;
  const tokens = s.split(".");
  if (tokens.some((t) => t === "")) {
    return s.startsWith(".") || s.endsWith(".") ? `A ${what} can't start or end with a dot.` : `A ${what} can't have two dots in a row.`;
  }
  if (tokens.some((t) => t === "*" || t === ">")) return `Use one concrete ${what}: * and > are wildcards, for subscribing.`;
  return null;
}

/** Whether a user with these permissions may publish to (or subscribe to) `subject`. */
export function permits(perm: SubjectPermissionDto | undefined, subject: string): boolean {
  if (!perm) return true;
  if (perm.allow && !perm.allow.some((p) => subjectMatches(p, subject))) return false;
  return !perm.deny.some((p) => subjectMatches(p, subject));
}

/** The stream that stores messages published to `subject`, if any. */
export function streamFor(streams: StreamInfoDto[], subject: string): string | undefined {
  return streams.find((s) => s.config.subjects.some((f) => subjectMatches(f, subject)))?.config.name;
}

// --- headers -----------------------------------------------------------------------

export interface HeaderIssue {
  line: number;
  message: string;
  /** The message can't be sent as is. */
  blocking: boolean;
}

/** Parse `Key: Value` lines, saying which lines are skipped or wrong instead of dropping them silently. */
export function parseHeaderLines(raw: string): { headers: MessageHeader[]; issues: HeaderIssue[] } {
  const headers: MessageHeader[] = [];
  const issues: HeaderIssue[] = [];
  raw.split("\n").forEach((text, i) => {
    const line = text.trim();
    if (line === "") return;
    const colon = line.indexOf(":");
    if (colon < 0) {
      issues.push({ line: i + 1, message: `Line ${i + 1} has no ':' and is skipped.`, blocking: false });
      return;
    }
    const name = line.slice(0, colon).trim();
    if (name === "") {
      issues.push({ line: i + 1, message: `Line ${i + 1} has no header name and is skipped.`, blocking: false });
      return;
    }
    if (/[\s\x00-\x1f\x7f]/.test(name)) {
      issues.push({ line: i + 1, message: `Line ${i + 1}: a header name can't contain spaces.`, blocking: true });
      return;
    }
    headers.push({ name, value: line.slice(colon + 1).trim() });
  });
  return { headers, issues };
}

/** Bytes the header block takes on the wire (`NATS/1.0` line, one line per header, blank line). */
export function headerBytes(headers: MessageHeader[]): number {
  if (headers.length === 0) return 0;
  const enc = new TextEncoder();
  return headers.reduce((n, h) => n + enc.encode(`${h.name}: ${h.value}\r\n`).length, "NATS/1.0\r\n\r\n".length);
}

// --- building a message --------------------------------------------------------------

/** A problem in the draft that stops it being sent, worded for the developer. */
export class DraftError extends Error {}

export interface BuiltMessage {
  subject: string;
  headers: MessageHeader[];
  /** Names of headers Studio added, so the preview can say so. */
  added: string[];
  payload: string;
  encoding: PayloadEncoding;
  /** The payload bytes on the wire. */
  bytes: Uint8Array;
  /** The body as text, for formats that send text. */
  text?: string;
  headerBytes: number;
}

function hexToBytes(text: string): Uint8Array | null {
  const clean = text.replace(/0x/gi, "").replace(/[\s,]/g, "");
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Turn the filled-in body into what goes on the wire. Throws `DraftError`. */
export function encodeBody(format: BodyFormat, text: string): { payload: string; encoding: PayloadEncoding; bytes: Uint8Array } {
  switch (format) {
    case BodyFormat.Hex: {
      const bytes = hexToBytes(text);
      if (!bytes) throw new DraftError("This isn't hex: use pairs of 0-9 and a-f, like 48 65 6c 6c 6f.");
      return { payload: bytesToBase64(bytes), encoding: PayloadEncoding.Base64, bytes };
    }
    case BodyFormat.Base64: {
      const clean = text.replace(/\s/g, "");
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
        throw new DraftError("This isn't base64: use A-Z, a-z, 0-9, + and /, padded with = to a multiple of 4 characters.");
      }
      return { payload: clean, encoding: PayloadEncoding.Base64, bytes: b64ToBytes(clean) };
    }
    case BodyFormat.Msgpack:
    case BodyFormat.Proto: {
      let value: unknown;
      try {
        JSON.parse(text); // strict: no placeholders left over
        value = parseExact(text);
      } catch {
        throw new DraftError(`${format === BodyFormat.Proto ? "Protobuf" : "MessagePack"} is written as JSON here, and this isn't valid JSON.`);
      }
      let bytes: Uint8Array;
      try {
        if (format === BodyFormat.Msgpack) bytes = encodeMsgpack(value);
        else {
          if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error('write an object of field numbers, like {"1": 150, "2": "hello"}');
          bytes = encodeProtoWire(value as Record<string, unknown>);
        }
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        throw new DraftError(`Can't encode this as ${format === BodyFormat.Proto ? "Protobuf" : "MessagePack"}: ${why}.`);
      }
      return { payload: bytesToBase64(bytes), encoding: PayloadEncoding.Base64, bytes };
    }
    default:
      return { payload: text, encoding: PayloadEncoding.Utf8, bytes: new TextEncoder().encode(text) };
  }
}

/** The message a draft sends, with the given placeholder values. Throws `DraftError`. */
export function buildMessage(d: Draft, value: (name: string) => string): BuiltMessage {
  const subjectProblem = publishSubjectError(d.subject);
  if (subjectProblem) throw new DraftError(subjectProblem);
  const parsed = parseHeaderLines(d.headers);
  const blocking = parsed.issues.find((i) => i.blocking);
  if (blocking) throw new DraftError(blocking.message);
  const text = fill(d.body, value);
  const { payload, encoding, bytes } = encodeBody(d.format, text);
  const headers = parsed.headers.map((h) => ({ name: h.name, value: fill(h.value, value) }));
  const added: string[] = [];
  const ct = CONTENT_TYPE[d.format];
  if (d.contentType && ct && !headers.some((h) => h.name.toLowerCase() === "content-type")) {
    headers.push({ name: "Content-Type", value: ct });
    added.push("Content-Type");
  }
  const isText = d.format === BodyFormat.Json || d.format === BodyFormat.Text;
  return { subject: d.subject.trim(), headers, added, payload, encoding, bytes, text: isText ? text : undefined, headerBytes: headerBytes(headers) };
}

// --- JetStream acknowledgement ---------------------------------------------------------

export type AckResult =
  | { kind: "stored"; stream: string; seq: number; duplicate: boolean }
  | { kind: "refused"; description: string; errCode?: number }
  | { kind: "other"; preview: string };

/** Read a stream's reply to a publish: stored (with sequence), refused, or a reply that isn't a stream's. */
export const isTimeout = (e: unknown): boolean =>
  e instanceof NatsStudioError && (e.code === ErrorCode.RequestTimeout || e.code === ErrorCode.Timeout);

export function parsePubAck(reply: Pick<MessageView, "payloadBase64" | "preview">): AckResult {
  try {
    const o = JSON.parse(new TextDecoder().decode(b64ToBytes(reply.payloadBase64))) as Record<string, unknown>;
    // The error comes first: a refusal also names the stream, with sequence 0.
    const err = o.error as { description?: unknown; err_code?: unknown } | undefined;
    if (err && typeof err === "object") {
      return {
        kind: "refused",
        description: typeof err.description === "string" ? err.description : "the stream refused the message",
        errCode: typeof err.err_code === "number" ? err.err_code : undefined,
      };
    }
    if (typeof o.stream === "string" && typeof o.seq === "number") {
      return { kind: "stored", stream: o.stream, seq: o.seq, duplicate: o.duplicate === true };
    }
  } catch {
    // not JSON: some other subscriber answered
  }
  return { kind: "other", preview: reply.preview };
}

// --- templates and the CLI ---------------------------------------------------------------

/** The format a saved template was written in: saved with it, or a best guess for older ones. */
export function formatOf(t: Pick<SavedRequestDto, "format" | "encoding" | "payload">): BodyFormat {
  if (t.format) return t.format;
  if (t.encoding === PayloadEncoding.Base64) return BodyFormat.Base64;
  return prettifyJson(t.payload) !== null ? BodyFormat.Json : BodyFormat.Text;
}

/** Whether the draft still matches the template it was loaded from. */
export function matchesTemplate(t: SavedRequestDto, d: Draft): boolean {
  return (
    t.subject === d.subject.trim() &&
    t.payload === d.body &&
    headersToRaw(t.headers) === headersToRaw(parseHeaderLines(d.headers).headers) &&
    formatOf(t) === d.format
  );
}

/**
 * The same message as a `nats pub` command, for text bodies. It sends
 * message 1 as previewed; templates are switched off if the text happens to
 * contain `{{`, so the CLI doesn't treat it as one of its own.
 */
export function natsPubCommand(m: BuiltMessage, opts: { context?: string; reply?: string; jetstream?: boolean }): string | null {
  if (m.text === undefined) return null;
  const args = ["nats"];
  if (opts.context) args.push("--context", shellQuote(opts.context));
  args.push("pub");
  for (const h of m.headers) args.push("-H", shellQuote(`${h.name}:${h.value}`));
  if (opts.reply) args.push("--reply", shellQuote(opts.reply));
  if (opts.jetstream) args.push("--jetstream");
  if (m.text.includes("{{")) args.push("--no-templates");
  args.push(shellQuote(m.subject), shellQuote(m.text));
  return args.join(" ");
}
