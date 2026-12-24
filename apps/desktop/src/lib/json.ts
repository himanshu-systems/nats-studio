// A small JSON reader that keeps every value as it was written. `JSON.parse`
// rounds integers past 2^53, so anything shown or re-indented for the reader
// goes through this instead. `{{placeholders}}` are accepted for the Publisher.

export interface Tok {
  kind: "punct" | "string" | "number" | "literal" | "placeholder";
  text: string;
  at: number;
}

export type JsonNode = { t: "obj"; members: [Tok, JsonNode][] } | { t: "arr"; items: JsonNode[] } | { t: "val"; tok: Tok };

export class JsonSyntax extends Error {
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL = /(?:true|false|null)(?![\w])/y;
const TOKEN_PLACEHOLDER = /\{\{\s*[\w.-]+\s*\}\}/y;

const show = (c: string): string => (c === "\n" ? "a line break" : `'${c}'`);

export function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i += 1;
      continue;
    }
    if (c === "{" && src[i + 1] === "{") {
      TOKEN_PLACEHOLDER.lastIndex = i;
      const m = TOKEN_PLACEHOLDER.exec(src);
      if (m) {
        out.push({ kind: "placeholder", text: m[0], at: i });
        i += m[0].length;
        continue;
      }
    }
    if ("{}[]:,".includes(c)) {
      out.push({ kind: "punct", text: c, at: i });
      i += 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= src.length) throw new JsonSyntax("A string isn't closed: add the ending \"", i);
        const d = src[j]!;
        if (d === '"') break;
        if (d === "\\") {
          const e = src[j + 1] ?? "";
          if (e === "u") {
            if (!/^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) throw new JsonSyntax("\\u must be followed by 4 hex digits", j);
            j += 6;
            continue;
          }
          if (!'"\\/bfnrt'.includes(e) || e === "") throw new JsonSyntax(`Unknown escape \\${e} in a string`, j);
          j += 2;
          continue;
        }
        if (d.charCodeAt(0) < 0x20) {
          throw new JsonSyntax(d === "\n" ? "A string can't run onto the next line: close it, or write \\n" : "A control character in a string must be escaped", j);
        }
        j += 1;
      }
      out.push({ kind: "string", text: src.slice(i, j + 1), at: i });
      i = j + 1;
      continue;
    }
    NUMBER.lastIndex = i;
    const n = NUMBER.exec(src);
    if (n && n[0] !== "-") {
      out.push({ kind: "number", text: n[0], at: i });
      i += n[0].length;
      continue;
    }
    LITERAL.lastIndex = i;
    const l = LITERAL.exec(src);
    if (l) {
      out.push({ kind: "literal", text: l[0], at: i });
      i += l[0].length;
      continue;
    }
    if (c === "'") throw new JsonSyntax("JSON strings use double quotes, not single quotes", i);
    const word = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 40))?.[0];
    throw new JsonSyntax(word ? `Unexpected ${word}: text values need double quotes` : `Unexpected ${show(c)}`, i);
  }
  return out;
}

const isPunct = (t: Tok | undefined, p: string): boolean => t?.kind === "punct" && t.text === p;
const tokName = (t: Tok): string => (t.kind === "punct" ? `'${t.text}'` : t.kind === "placeholder" ? t.text : t.text.length > 24 ? `${t.text.slice(0, 24)}…` : t.text);

export function parse(toks: Tok[], srcLen: number): JsonNode {
  let p = 0;
  const fail = (expected: string): never => {
    const t = toks[p];
    if (!t) throw new JsonSyntax(`The text ends early: expected ${expected}`, srcLen);
    const prev = toks[p - 1];
    if (isPunct(prev, ",") && (isPunct(t, "}") || isPunct(t, "]"))) {
      throw new JsonSyntax(`JSON doesn't allow a comma before ${tokName(t)}: remove it`, prev!.at);
    }
    throw new JsonSyntax(`Expected ${expected}, found ${tokName(t)}`, t.at);
  };
  const value = (): JsonNode => {
    const t = toks[p];
    if (!t) return fail("a value");
    if (isPunct(t, "{")) {
      p += 1;
      const members: [Tok, JsonNode][] = [];
      if (isPunct(toks[p], "}")) {
        p += 1;
        return { t: "obj", members };
      }
      for (;;) {
        const k = toks[p];
        if (!k || (k.kind !== "string" && k.kind !== "placeholder")) return fail("a property name in double quotes");
        p += 1;
        if (!isPunct(toks[p], ":")) return fail("':' after the property name");
        p += 1;
        members.push([k, value()]);
        if (isPunct(toks[p], ",")) {
          p += 1;
          continue;
        }
        if (isPunct(toks[p], "}")) {
          p += 1;
          return { t: "obj", members };
        }
        return fail("',' or '}'");
      }
    }
    if (isPunct(t, "[")) {
      p += 1;
      const items: JsonNode[] = [];
      if (isPunct(toks[p], "]")) {
        p += 1;
        return { t: "arr", items };
      }
      for (;;) {
        items.push(value());
        if (isPunct(toks[p], ",")) {
          p += 1;
          continue;
        }
        if (isPunct(toks[p], "]")) {
          p += 1;
          return { t: "arr", items };
        }
        return fail("',' or ']'");
      }
    }
    if (t.kind === "punct") return fail("a value");
    p += 1;
    return { t: "val", tok: t };
  };
  const root = value();
  if (p < toks.length) fail("the end of the text");
  return root;
}

function print(n: JsonNode, indent: string): string {
  if (n.t === "val") return n.tok.text;
  const inner = `${indent}  `;
  if (n.t === "arr") {
    return n.items.length === 0 ? "[]" : `[\n${n.items.map((x) => inner + print(x, inner)).join(",\n")}\n${indent}]`;
  }
  return n.members.length === 0
    ? "{}"
    : `{\n${n.members.map(([k, v]) => `${inner}${k.text}: ${print(v, inner)}`).join(",\n")}\n${indent}}`;
}

export function lineCol(src: string, at: number): { line: number; column: number } {
  const before = src.slice(0, at);
  const line = before.split("\n").length;
  return { line, column: at - before.lastIndexOf("\n") };
}

/**
 * `JSON.parse`, except that a whole number too big for it stays exact, as a
 * bigint: for encoding what was typed. The text must already be valid JSON.
 */
export function parseExact(src: string): unknown {
  const value = (n: JsonNode): unknown => {
    if (n.t === "arr") return n.items.map(value);
    if (n.t === "obj") return Object.fromEntries(n.members.map(([k, v]) => [JSON.parse(k.text) as string, value(v)]));
    const { text } = n.tok;
    return /^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text)) ? BigInt(text) : (JSON.parse(text) as unknown);
  };
  return value(parse(tokenize(src), src.length));
}

/**
 * Re-indent JSON without re-encoding any of it: numbers keep every digit
 * (no rounding past 2^53), strings keep their escapes, and placeholders stay
 * where they are. Null when the text isn't JSON.
 */
export function prettifyJson(src: string): string | null {
  try {
    return print(parse(tokenize(src), src.length), "");
  } catch {
    return null;
  }
}
