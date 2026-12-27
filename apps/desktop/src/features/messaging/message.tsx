import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import type { MessageView, MessageHeader } from "@bindings";
import { NatsStudioError } from "@bindings";
import { Badge, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { prettifyJson } from "../../lib/json";
import { useTimeFormat } from "../../lib/time";

/** How long an interactive publish waits for the server to refuse it. Core
 *  NATS never acknowledges a publish, so silence for this long counts as sent
 *  (ADR-0023 §2.3). Loops (e.g. "Ack all") don't wait. */
export const PUBLISH_CONFIRM_MS = 300;

export function errorMessage(e: unknown): string {
  if (e instanceof NatsStudioError) return `${e.code}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

/** A friendly diagnosis of a failed IPC call: a one-line summary, a hint at
 *  what usually causes it and what to do, and the full raw detail (error
 *  code, message, and cause chain) for anyone who needs to see exactly what
 *  the server said. */
export interface ErrorExplanation {
  code: string | null;
  summary: string;
  hint: string;
  detail: string;
  retriable: boolean;
}

const KNOWN_ERROR_HINTS: Partial<Record<string, { summary: string; hint: string }>> = {
  STREAM_NOT_FOUND: {
    summary: "Stream not found.",
    hint: "It may have just been deleted (in another tab, or by another tool). The list will refresh, so pick another.",
  },
  CONSUMER_NOT_FOUND: {
    summary: "Consumer not found, or it can't be pulled from.",
    hint: "It may have been deleted, or it's a push consumer (push consumers deliver to a subject instead of being pulled). The list will refresh.",
  },
  JETSTREAM_NOT_ENABLED: {
    summary: "JetStream isn't enabled for this connection.",
    hint: "Enable JetStream on the NATS server, or connect with an account that has it enabled.",
  },
  CONNECTION_CLOSED: {
    summary: "The connection to the server closed.",
    hint: "Reconnect from the Connections page, then try again.",
  },
  CONNECTION_TIMEOUT: {
    summary: "Timed out reaching the server.",
    hint: "Check the server is running and reachable, then try again.",
  },
  AUTH_FAILED: {
    summary: "The server rejected the credentials.",
    hint: "Check the user name and password (or token, NKey, credentials file) in the connection profile. Retrying with the same credentials won't help.",
  },
  TLS_ERROR: {
    summary: "The TLS handshake failed.",
    hint: "Check the server address (tls:// or nats://), the CA certificate, and whether the server requires a client certificate.",
  },
  IO: {
    summary: "Couldn't reach the server.",
    hint: "Check the address and port, and that the server is running. Safe to retry.",
  },
  REQUEST_TIMEOUT: {
    summary: "The request timed out waiting for a reply.",
    hint: "The server didn't respond in time. It may be under load or unreachable; it's safe to retry.",
  },
  NO_RESPONDERS: {
    summary: "Nobody answered this request.",
    hint: "The JetStream API subject had no responder. Check that the server is running with JetStream enabled.",
  },
  PERMISSION_DENIED: {
    summary: "Permission denied.",
    hint: "This connection's credentials/account don't allow this operation.",
  },
};

/** The server's refusal names the subject (ADR-0023): say which, and why it
 *  matters, instead of a generic "permission denied". */
function explainPermission(message: string): { summary: string; hint: string } {
  const what = message.replace(/^permission denied:\s*/i, "");
  const summary = what.charAt(0).toUpperCase() + what.slice(1);
  if (/inbox prefix/i.test(message)) {
    return {
      summary: "Replies can't reach this user.",
      hint: "The user may not subscribe to the reply inbox (_INBOX.>), so every request and JetStream call fails. Set an inbox prefix the user is allowed to subscribe to in the connection profile's Inbox prefix field, or ask an admin to allow _INBOX.>.",
    };
  }
  const subject = /"([^"]+)"/.exec(message)?.[1];
  if (subject?.startsWith("$JS.")) {
    return {
      summary,
      hint: `This user may not use that JetStream API. An admin can allow "${subject}" in the user's publish permissions.`,
    };
  }
  return {
    summary,
    hint: "This user's permissions don't allow it. The connection is still open; other operations keep working.",
  };
}

/** A refusal by the app itself (ADR-0020), not by the server. */
function explainAccessLevel(message: string): { summary: string; hint: string } {
  return {
    summary: message.replace(/^permission denied:\s*/i, ""),
    hint: "NATS Studio stopped this before it reached the server. To allow it, change the access level in the connection's profile.",
  };
}

function knownExplanation(e: NatsStudioError): { summary: string; hint: string } | undefined {
  if (e.code === "PERMISSION_DENIED") {
    if (/set on its profile/i.test(e.message)) return explainAccessLevel(e.message);
    if (/refused|inbox prefix/i.test(e.message)) return explainPermission(e.message);
  }
  return KNOWN_ERROR_HINTS[e.code];
}

export function explainError(e: unknown): ErrorExplanation {
  if (e instanceof NatsStudioError) {
    const known = knownExplanation(e);
    const detail = [`${e.code}: ${e.message}`, ...e.causes].join("\n");
    return {
      code: e.code,
      summary: known?.summary ?? e.message,
      hint: known?.hint ?? (e.retriable ? "This looks temporary, so it's safe to retry." : "See details below."),
      detail,
      retriable: e.retriable,
    };
  }
  const message = e instanceof Error ? e.message : String(e);
  return { code: null, summary: message, hint: "Unexpected error. The details are below.", detail: message, retriable: false };
}

/** Format a byte count with binary units (B / KiB / MiB / …). */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KiB", "MiB", "GiB", "TiB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(1)} ${u[i]}`;
}

/** Parse a `Key: Value` per-line textarea into wire headers, skipping blanks. */
export function parseHeaders(raw: string): MessageHeader[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line.includes(":"))
    .map((line) => {
      const idx = line.indexOf(":");
      return { name: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() };
    })
    .filter((h) => h.name.length > 0);
}

/** Render headers back into the `Key: Value` per-line shape the form edits — inverse of `parseHeaders`. */
export function headersToRaw(headers: MessageHeader[]): string {
  return headers.map((h) => `${h.name}: ${h.value}`).join("\n");
}

const FORMAT_TONE: Record<string, "accent" | "positive" | "neutral" | "warning"> = {
  json: "accent",
  text: "positive",
  binary: "warning",
  empty: "neutral",
};

/** Compact one-line metadata row for a decoded message. */
export function MessageMeta({ view }: { view: MessageView }): JSX.Element {
  const times = useTimeFormat();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className="font-medium text-content">{view.subject}</span>
      <Badge tone={FORMAT_TONE[view.format] ?? "neutral"}>{view.format}</Badge>
      <span className="tabular-nums">{fmtBytes(view.size)}</span>
      {view.compression !== "none" && <Badge tone="warning">{view.compression}</Badge>}
      {view.reply && <span className="truncate">reply → {view.reply}</span>}
      <span className="text-faint">{times.clock(view.ts)}</span>
    </div>
  );
}

// --- payload decoding --------------------------------------------------------

const MAX_RENDER = 64 * 1024;
type Mode = "json" | "text" | "hex" | "proto" | "msgpack" | "base64";

export function b64ToBytes(b64: string): Uint8Array {
  try {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  } catch {
    return new Uint8Array();
  }
}

const utf8 = (b: Uint8Array): string => new TextDecoder("utf-8", { fatal: false }).decode(b);

/** Indented, or null when it isn't JSON. */
function prettyJson(bytes: Uint8Array): string | null {
  const text = utf8(bytes);
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  // Not JSON.stringify(JSON.parse(..)): that rounds integers past 2^53.
  return prettifyJson(text) ?? text;
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** gzip or zlib, going by how the payload opens. */
export function packingOf(bytes: Uint8Array): "gzip" | "deflate" | null {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return "gzip";
  if (bytes[0] === 0x78 && [0x01, 0x5e, 0x9c, 0xda].includes(bytes[1] ?? -1)) return "deflate";
  return null;
}

/** What one message may unpack to, so a few KB from a stranger can't fill memory. */
const UNPACK_LIMIT = 4 * 1024 * 1024;

/** Unpack a compressed payload, stopping at `limit` bytes. Rejects if it isn't one. */
export async function unpack(
  bytes: Uint8Array,
  format: "gzip" | "deflate",
  limit = UNPACK_LIMIT,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const stream = new DecompressionStream(format);
  const writer = stream.writable.getWriter();
  // A broken payload rejects these too; reading reports it.
  writer.write(bytes.slice()).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    const part = next.value.subarray(0, limit - size);
    parts.push(part);
    size += part.length;
    if (part.length < next.value.length) {
      cut = true;
      reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return { bytes: out, cut };
}

export function hexdump(bytes: Uint8Array): string {
  const lines: string[] = [];
  const n = Math.min(bytes.length, MAX_RENDER);
  for (let o = 0; o < n; o += 16) {
    const chunk = bytes.subarray(o, Math.min(o + 16, n));
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(chunk, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${o.toString(16).padStart(8, "0")}  ${hex.padEnd(47)}  ${ascii}`);
  }
  if (bytes.length > n) lines.push(`… ${(bytes.length - n).toLocaleString()} more bytes`);
  return lines.join("\n");
}

function readVarint(bytes: Uint8Array, start: number): [bigint, number] | null {
  let shift = 0n;
  let result = 0n;
  let i = start;
  while (i < bytes.length) {
    const b = bytes[i++]!;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, i];
    shift += 7n;
    if (shift > 70n) return null;
  }
  return null;
}

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** Schema-less protobuf wire-format decode: field number, wire type, raw value. */
export function decodeProto(bytes: Uint8Array): string | null {
  const out: string[] = [];
  let i = 0;
  let guard = 0;
  while (i < bytes.length && guard++ < 20000) {
    const tag = readVarint(bytes, i);
    if (!tag) return null;
    const [t, ni] = tag;
    i = ni;
    const field = Number(t >> 3n);
    const wire = Number(t & 7n);
    if (field === 0) return null;
    if (wire === 0) {
      const v = readVarint(bytes, i);
      if (!v) return null;
      i = v[1];
      out.push(`${field}: varint  ${v[0].toString()}`);
    } else if (wire === 1) {
      if (i + 8 > bytes.length) return null;
      const s = bytes.subarray(i, i + 8);
      i += 8;
      out.push(`${field}: fixed64 0x${toHex(s.slice().reverse())}`);
    } else if (wire === 2) {
      const l = readVarint(bytes, i);
      if (!l) return null;
      i = l[1];
      const len = Number(l[0]);
      if (i + len > bytes.length) return null;
      const s = bytes.subarray(i, i + len);
      i += len;
      const text = utf8(s);
      const printable = /^[\t\n\r\x20-\x7e]*$/.test(text);
      out.push(`${field}: len=${len}  ${printable ? JSON.stringify(text) : `0x${toHex(s.subarray(0, 32))}${len > 32 ? "…" : ""}`}`);
    } else if (wire === 5) {
      if (i + 4 > bytes.length) return null;
      const s = bytes.subarray(i, i + 4);
      i += 4;
      out.push(`${field}: fixed32 0x${toHex(s.slice().reverse())}`);
    } else {
      return null; // groups / invalid wire types
    }
  }
  return out.length ? out.join("\n") : null;
}

/** Minimal MessagePack decoder (common subset). Returns the decoded value, or
 *  throws if the bytes aren't valid / fully-consumed MessagePack. */
export function decodeMsgpack(bytes: Uint8Array): unknown {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const big = (v: bigint): number | string =>
    v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  const str = (len: number): string => {
    const s = utf8(bytes.subarray(pos, pos + len));
    pos += len;
    return s;
  };
  const bin = (len: number): string => {
    const s = bytes.subarray(pos, pos + len);
    pos += len;
    return `<bin ${len}B 0x${toHex(s.subarray(0, 16))}${len > 16 ? "…" : ""}>`;
  };
  const arr = (n: number): unknown[] => {
    const a: unknown[] = [];
    for (let i = 0; i < n; i++) a.push(read());
    return a;
  };
  const map = (n: number): Record<string, unknown> => {
    const o: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const k = read();
      o[String(k)] = read();
    }
    return o;
  };
  function read(): unknown {
    const b = dv.getUint8(pos++);
    if (b <= 0x7f) return b;
    if (b >= 0xe0) return b - 256;
    if (b <= 0x8f) return map(b & 0x0f);
    if (b <= 0x9f) return arr(b & 0x0f);
    if (b <= 0xbf) return str(b & 0x1f);
    switch (b) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xcc: return dv.getUint8(pos++);
      case 0xcd: { const v = dv.getUint16(pos); pos += 2; return v; }
      case 0xce: { const v = dv.getUint32(pos); pos += 4; return v; }
      case 0xcf: { const v = dv.getBigUint64(pos); pos += 8; return big(v); }
      case 0xd0: return dv.getInt8(pos++);
      case 0xd1: { const v = dv.getInt16(pos); pos += 2; return v; }
      case 0xd2: { const v = dv.getInt32(pos); pos += 4; return v; }
      case 0xd3: { const v = dv.getBigInt64(pos); pos += 8; return big(v); }
      case 0xca: { const v = dv.getFloat32(pos); pos += 4; return v; }
      case 0xcb: { const v = dv.getFloat64(pos); pos += 8; return v; }
      case 0xd9: { const l = dv.getUint8(pos++); return str(l); }
      case 0xda: { const l = dv.getUint16(pos); pos += 2; return str(l); }
      case 0xdb: { const l = dv.getUint32(pos); pos += 4; return str(l); }
      case 0xc4: { const l = dv.getUint8(pos++); return bin(l); }
      case 0xc5: { const l = dv.getUint16(pos); pos += 2; return bin(l); }
      case 0xc6: { const l = dv.getUint32(pos); pos += 4; return bin(l); }
      case 0xdc: { const l = dv.getUint16(pos); pos += 2; return arr(l); }
      case 0xdd: { const l = dv.getUint32(pos); pos += 4; return arr(l); }
      case 0xde: { const l = dv.getUint16(pos); pos += 2; return map(l); }
      case 0xdf: { const l = dv.getUint32(pos); pos += 4; return map(l); }
      default: throw new Error(`unsupported msgpack byte 0x${b.toString(16)}`);
    }
  }
  const result = read();
  if (pos !== bytes.length) throw new Error("trailing bytes"); // guards against false positives
  return result;
}

// --- payload encoding (Publisher) -------------------------------------------
// Symmetric with the decoders above so the Publisher can compose every format
// the viewer can render.

/** Base64-encode raw bytes (btoa over a binary string). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Both formats stop at 64 bits, signed or unsigned. */
const fits64 = (n: bigint): boolean => n >= -(1n << 63n) && n < 1n << 64n;

/** Encode a JSON-compatible value (bigints included) to MessagePack bytes
 *  (common subset). Throws on values it can't represent. Inverse of
 *  `decodeMsgpack`. */
export function encodeMsgpack(value: unknown): Uint8Array {
  const out: number[] = [];
  const te = new TextEncoder();
  const u16 = (n: number): void => void out.push((n >> 8) & 0xff, n & 0xff);
  const u32 = (n: number): void => void out.push((n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff);
  const bytes = (b: Uint8Array): void => {
    for (const x of b) out.push(x);
  };
  const integer = (n: bigint): void => {
    const v = Number(n);
    if (n >= -0x80000000n && n <= 0xffffffffn) {
      if (v >= 0) {
        if (v <= 0x7f) out.push(v);
        else if (v <= 0xff) out.push(0xcc, v);
        else if (v <= 0xffff) (out.push(0xcd), u16(v));
        else (out.push(0xce), u32(v));
      } else if (v >= -32) out.push(v & 0xff);
      else if (v >= -128) out.push(0xd0, v & 0xff);
      else if (v >= -32768) (out.push(0xd1), u16(v & 0xffff));
      else (out.push(0xd2), u32(v >>> 0));
      return;
    }
    if (!fits64(n)) throw new Error(`${n} doesn't fit in 64 bits`);
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt.asUintN(64, n));
    out.push(n < 0n ? 0xd3 : 0xcf);
    bytes(b);
  };
  const write = (v: unknown): void => {
    if (v === null || v === undefined) return void out.push(0xc0);
    if (v === true) return void out.push(0xc3);
    if (v === false) return void out.push(0xc2);
    if (typeof v === "bigint" || (typeof v === "number" && Number.isSafeInteger(v))) return integer(BigInt(v));
    if (typeof v === "number") {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setFloat64(0, v);
      out.push(0xcb);
      bytes(b);
      return;
    }
    if (typeof v === "string") {
      const b = te.encode(v);
      if (b.length <= 0x1f) out.push(0xa0 | b.length);
      else if (b.length <= 0xff) out.push(0xd9, b.length);
      else if (b.length <= 0xffff) (out.push(0xda), u16(b.length));
      else (out.push(0xdb), u32(b.length));
      bytes(b);
      return;
    }
    if (Array.isArray(v)) {
      if (v.length <= 0x0f) out.push(0x90 | v.length);
      else if (v.length <= 0xffff) (out.push(0xdc), u16(v.length));
      else (out.push(0xdd), u32(v.length));
      for (const item of v) write(item);
      return;
    }
    if (typeof v === "object") {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length <= 0x0f) out.push(0x80 | entries.length);
      else if (entries.length <= 0xffff) (out.push(0xde), u16(entries.length));
      else (out.push(0xdf), u32(entries.length));
      for (const [k, val] of entries) (write(k), write(val));
      return;
    }
    throw new Error(`cannot encode ${typeof v} to MessagePack`);
  };
  write(value);
  return new Uint8Array(out);
}

/** Encode a flat `{ "<fieldNumber>": value }` object to protobuf wire bytes:
 *  integer→varint, boolean→varint(0/1), string→length-delimited. Schema-less,
 *  inverse of `decodeProto`. Throws on unsupported values / field numbers. */
export function encodeProtoWire(obj: Record<string, unknown>): Uint8Array {
  const out: number[] = [];
  const te = new TextEncoder();
  const varint = (value: bigint): void => {
    let v = value & ((1n << 64n) - 1n);
    do {
      let byte = Number(v & 0x7fn);
      v >>= 7n;
      if (v !== 0n) byte |= 0x80;
      out.push(byte);
    } while (v !== 0n);
  };
  for (const [key, val] of Object.entries(obj)) {
    const field = Number(key);
    if (!Number.isInteger(field) || field < 1) throw new Error(`invalid field number "${key}" (use positive integers)`);
    if (typeof val === "boolean") {
      varint(BigInt(field * 8));
      varint(val ? 1n : 0n);
    } else if (typeof val === "bigint" || (typeof val === "number" && Number.isInteger(val))) {
      const n = BigInt(val);
      if (!fits64(n)) throw new Error(`field ${field}: ${n} doesn't fit in 64 bits`);
      varint(BigInt(field * 8));
      varint(n);
    } else if (typeof val === "string") {
      const b = te.encode(val);
      varint(BigInt(field * 8 + 2));
      varint(BigInt(b.length));
      for (const x of b) out.push(x);
    } else {
      throw new Error(`field ${field}: unsupported value (use integer, boolean, or string)`);
    }
  }
  return new Uint8Array(out);
}

// --- message export (JSON / CSV) --------------------------------------------

/** The payload as it should appear in an export: decoded text for anything
 *  that isn't raw binary (same `preview` a non-binary format already carries),
 *  base64 for genuinely binary payloads. */
/** The payload as it was sent. `preview` is a re-written copy (keys sorted). */
function exportPayload(view: MessageView): string {
  return view.format === "binary" ? view.payloadBase64 : utf8(b64ToBytes(view.payloadBase64));
}

/** RFC 4180 field quoting — wrap in quotes (doubling embedded quotes) whenever
 *  the value contains a comma, quote, or newline. */
function csvField(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(views: MessageView[]): string {
  const lines = views.map((v) =>
    [v.seq, v.subject, v.ts, v.size, exportPayload(v)].map(csvField).join(","),
  );
  return ["seq,subject,timestamp,size,payload", ...lines].join("\r\n");
}

export function toJson(views: MessageView[]): string {
  const rows = views.map((v) => ({
    seq: v.seq,
    subject: v.subject,
    headers: v.headers,
    timestamp: v.ts,
    size: v.size,
    payload: exportPayload(v),
  }));
  return JSON.stringify(rows, null, 2);
}

/** Text -> Blob download via a synthetic anchor (same pattern as the
 *  base64 -> Blob download used for Object Store downloads). */
function downloadText(name: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Export a list of already-decoded messages as pretty JSON or flattened CSV,
 *  triggering a browser download. `namePart` seeds the filename (e.g. the
 *  stream or subject currently being viewed). Returns the filename so callers
 *  can confirm the download happened — see `useFlash`. */
export function exportMessages(views: MessageView[], namePart: string, format: "json" | "csv"): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safe = namePart.trim().replace(/[^a-zA-Z0-9._-]+/g, "_") || "messages";
  const name = `nats-studio-messages-${safe}-${stamp}.${format}`;
  if (format === "json") downloadText(name, toJson(views), "application/json");
  else downloadText(name, toCsv(views), "text/csv");
  return name;
}

/** A brief, self-clearing confirmation message — e.g. "Downloaded foo.json".
 *  Tauri windows have no browser chrome (no download bar/toast), so a Blob
 *  download otherwise gives no visible sign it worked. */
export function useFlash(ms = 2500): [string | null, (msg: string) => void] {
  const [message, setMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (msg: string): void => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setMessage(msg);
    timerRef.current = setTimeout(() => setMessage(null), ms);
  };
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  return [message, show];
}

/** Inline confirmation badge for a `useFlash` message — renders nothing while idle. */
export function FlashBadge({ message }: { message: string | null }): JSX.Element | null {
  if (!message) return null;
  return (
    <Badge tone="positive">
      <Icon name="check" size={12} />
      {message}
    </Badge>
  );
}

/** Payload viewer: format tabs (JSON / Text / Hex / Protobuf / MessagePack / Base64) + copy. */
export function PayloadView({ view, className }: { view: MessageView; className?: string }): JSX.Element {
  const bytes = useMemo(() => b64ToBytes(view.payloadBase64), [view.payloadBase64]);
  const [copied, setCopied] = useState(false);

  // Unpacked here, for the one message being read. `of` keeps the last message's
  // content off the screen while the next one is still unpacking.
  const packing = packingOf(bytes);
  const [opened, setOpened] = useState<{ of: Uint8Array; bytes: Uint8Array; cut: boolean } | null>(null);
  useEffect(() => {
    if (!packing || typeof DecompressionStream === "undefined") return;
    let live = true;
    unpack(bytes, packing).then(
      (result) => live && setOpened({ of: bytes, ...result }),
      () => {}, // it only opens like a compressed payload: show it as it is
    );
    return () => {
      live = false;
    };
  }, [bytes, packing]);
  const unpacked = opened?.of === bytes ? opened : null;
  const content = unpacked?.bytes ?? bytes;

  const looksMsgpack = (b: Uint8Array): boolean => {
    if (b.length === 0) return false;
    try {
      decodeMsgpack(b);
      return true;
    } catch {
      return false;
    }
  };
  // A Content-Type header (set by our Publisher, or any well-behaved producer)
  // pins the format so JSON opens as JSON and Protobuf as Protobuf, rather than
  // being guessed from the bytes.
  const contentType = view.headers.find((h) => h.name.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
  const modeFromCt: Mode | null = contentType.includes("json")
    ? "json"
    : contentType.includes("proto")
      ? "proto"
      : contentType.includes("msgpack")
        ? "msgpack"
        : contentType.includes("text/")
          ? "text"
          : null;
  const defaultMode = useMemo((): Mode => {
    if (modeFromCt) return modeFromCt;
    if (prettyJson(content) !== null) return "json";
    if (isUtf8(content)) return "text";
    return looksMsgpack(content) ? "msgpack" : "hex";
  }, [content, modeFromCt]);
  // A tab the reader chose stays chosen from message to message; until then each
  // message opens on the tab that suits it.
  const [picked, setPicked] = useState<Mode | null>(null);
  const mode = picked ?? defaultMode;

  // Hex and Base64 show the bytes as they were sent; the rest read the content.
  const rendered = useMemo((): string => {
    if (bytes.length === 0) return "";
    switch (mode) {
      case "json":
        return prettyJson(content) ?? "(not valid JSON)\n\n" + utf8(content.subarray(0, MAX_RENDER));
      case "text":
        return utf8(content.subarray(0, MAX_RENDER)) + (content.length > MAX_RENDER ? "\n… truncated" : "");
      case "hex":
        return hexdump(bytes);
      case "proto":
        return decodeProto(content) ?? "(not a valid protobuf wire-format message)";
      case "msgpack":
        try {
          return JSON.stringify(decodeMsgpack(content), null, 2);
        } catch {
          return "(not a valid MessagePack message)";
        }
      case "base64":
        return view.payloadBase64;
    }
  }, [bytes, content, mode, view.payloadBase64]);

  const copy = (): void => {
    void navigator.clipboard.writeText(rendered).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  const modes: Mode[] = ["json", "text", "hex", "proto", "msgpack", "base64"];
  const label = (m: Mode): string =>
    m === "proto" ? "Protobuf" : m === "msgpack" ? "MessagePack" : m === "base64" ? "Base64" : m === "json" ? "JSON" : m;

  return (
    <div className={cx("space-y-2", className)}>
      {view.headers.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border border-border bg-surface-2 p-2 text-xs">
          {view.headers.map((h, i) => (
            <div key={i} className="contents">
              <dt className="font-mono text-muted">{h.name}</dt>
              <dd className="truncate font-mono text-content">{h.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap rounded-lg border border-border bg-surface-2 p-0.5">
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPicked(m)}
              className={cx(
                "rounded-md px-2.5 py-1 text-2xs font-medium transition-colors",
                mode === m ? "bg-accent text-accent-content shadow-sm" : "text-muted hover:text-content",
              )}
            >
              {label(m)}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {unpacked && (
            <span className="text-2xs text-faint">
              {packing === "gzip" ? "gzip" : "zlib"}, {unpacked.cut ? "first " : ""}
              {fmtBytes(unpacked.bytes.length)} unpacked
            </span>
          )}
          <button
            type="button"
            onClick={copy}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-1 text-2xs text-muted transition-colors hover:text-content"
          >
            <Icon name={copied ? "check" : "copy"} size={13} />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      <pre className="max-h-[60vh] overflow-auto whitespace-pre rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-relaxed text-content">
        {bytes.length === 0 ? <span className="text-faint">(empty payload)</span> : rendered}
      </pre>
    </div>
  );
}
