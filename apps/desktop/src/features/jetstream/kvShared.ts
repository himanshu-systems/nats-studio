/** Query keys and value encoding shared by the Key-Value components. */

export const keysKey = (connId: string, bucket: string): [string, string, string] => ["kvKeys", connId, bucket];

export const entryKey = (connId: string, bucket: string, key: string): [string, string, string, string] => [
  "kvEntry",
  connId,
  bucket,
  key,
];

export const historyKey = (connId: string, bucket: string, key: string): [string, string, string, string] => [
  "kvHistory",
  connId,
  bucket,
  key,
];

/** Encode a UTF-8 string to base64 (browser-safe for typical KV value sizes). */
export function utf8ToBase64(s: string): string {
  return btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCodePoint(b)).join(""));
}

/** Decode base64 to UTF-8, or `null` if the bytes aren't valid UTF-8 (binary). */
export function base64ToUtf8(b64: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.codePointAt(0) ?? 0);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
