import { describe, expect, it } from "vitest";
import { BodyFormat, PayloadEncoding, type StreamInfoDto } from "@bindings";
import {
  DEFAULT_DRAFT,
  DraftError,
  buildMessage,
  checkJsonBody,
  encodeBody,
  fill,
  formatOf,
  matchesTemplate,
  messageValues,
  natsPubCommand,
  parseHeaderLines,
  parsePubAck,
  permits,
  prettifyJson,
  publishSubjectError,
  streamFor,
  undefinedPlaceholders,
  variesPerMessage,
  type Draft,
} from "./publishDraft";
import { decodeMsgpack, decodeProto } from "./message";

const draft = (over: Partial<Draft> = {}): Draft => ({ ...DEFAULT_DRAFT, ...over });
const NOW = new Date("2026-12-11T10:00:00.000Z");
const b64 = (s: string): string => btoa(s);

describe("placeholders", () => {
  it("gives a name one value per message, and a new one for the next message", () => {
    const one = messageValues([], 1, NOW);
    expect(fill("{{uuid}} {{ uuid }}", one).split(" ")[0]).toBe(fill("{{uuid}}", one));
    expect(fill("{{uuid}}", messageValues([], 2, NOW))).not.toBe(fill("{{uuid}}", one));
    expect(fill("{{seq}} {{timestamp}} {{epoch}}", messageValues([], 7, NOW))).toBe(`7 2026-12-11T10:00:00.000Z ${NOW.getTime()}`);
  });

  it("fills variables, lets built-ins win, and leaves unknown names empty", () => {
    const v = messageValues([{ name: "region", value: "eu" }, { name: "seq", value: "x" }], 3, NOW);
    expect(fill("{{region}}/{{seq}}/{{nope}}.", v)).toBe("eu/3/.");
  });

  it("lists placeholders that would be sent as nothing", () => {
    const d = draft({ body: '{"a":"{{orderId}}","b":{{seq}}}', headers: "X-Id: {{traceId}}", vars: [{ name: "traceId", value: "t" }] });
    expect(undefinedPlaceholders(d)).toEqual(["orderId"]);
    expect(variesPerMessage(d)).toBe(true);
    expect(variesPerMessage(draft({ body: "static", headers: "" }))).toBe(false);
  });
});

describe("prettifyJson", () => {
  it("keeps placeholders, in quotes and out", () => {
    expect(prettifyJson('{"id":"{{uuid}}","n":{{seq}},"tags":["a-{{seq}}"]}')).toBe(
      '{\n  "id": "{{uuid}}",\n  "n": {{seq}},\n  "tags": [\n    "a-{{seq}}"\n  ]\n}',
    );
  });

  it("never re-encodes a value: big numbers keep their digits, strings their escapes", () => {
    expect(prettifyJson('{"id":12345678901234567890,"s":"tab\\there \\u00e9","f":1.50}')).toBe(
      '{\n  "id": 12345678901234567890,\n  "s": "tab\\there \\u00e9",\n  "f": 1.50\n}',
    );
  });

  it("returns null for text that isn't JSON", () => {
    expect(prettifyJson("{a: 1}")).toBeNull();
    expect(prettifyJson('{"a":1,}')).toBeNull();
  });
});

describe("checkJsonBody", () => {
  const v = messageValues([{ name: "name", value: 'say "hi"' }], 1, NOW);

  it("accepts the default template", () => {
    expect(checkJsonBody(DEFAULT_DRAFT.body, v)).toEqual({ ok: true });
  });

  it("points at a trailing comma by line and column", () => {
    expect(checkJsonBody('{\n  "a": 1,\n}', v)).toMatchObject({ ok: false, message: expect.stringMatching(/comma before '}'/), line: 2, column: 9 });
  });

  it("says why a value needs quotes", () => {
    expect(checkJsonBody('{"a": hello}', v)).toMatchObject({ ok: false, message: expect.stringMatching(/hello.*double quotes/) });
    expect(checkJsonBody("{'a': 1}", v)).toMatchObject({ ok: false, message: expect.stringMatching(/double quotes, not single/) });
  });

  it("catches a placeholder outside quotes that doesn't fill in as a JSON value", () => {
    const r = checkJsonBody('{\n  "id": {{uuid}}\n}', v);
    expect(r).toMatchObject({ ok: false, line: 2, column: 9 });
    expect(r.ok ? "" : r.message).toMatch(/put it in quotes/);
    expect(checkJsonBody('{"n": {{seq}}, "e": {{epoch}}}', v)).toEqual({ ok: true });
  });

  it("catches a variable that breaks a string once filled in", () => {
    expect(checkJsonBody('{"greeting": "{{name}}"}', v)).toMatchObject({ ok: false, message: expect.stringMatching(/Once placeholders are filled in/) });
  });
});

describe("publishSubjectError", () => {
  it("accepts concrete subjects", () => {
    expect(publishSubjectError("orders.eu.new")).toBeNull();
    expect(publishSubjectError("  $JS.API.INFO ")).toBeNull();
  });

  it("explains each kind of subject that can't be published to", () => {
    expect(publishSubjectError("")).toMatch(/Enter a subject/);
    expect(publishSubjectError("orders.*")).toMatch(/wildcards/);
    expect(publishSubjectError("orders.>")).toMatch(/wildcards/);
    expect(publishSubjectError("orders.")).toMatch(/start or end with a dot/);
    expect(publishSubjectError("a..b")).toMatch(/two dots/);
    expect(publishSubjectError("a b")).toMatch(/spaces/);
    expect(publishSubjectError("orders.{{seq}}")).toMatch(/not in subjects/);
    expect(publishSubjectError("x.*", "reply subject")).toMatch(/concrete reply subject/);
  });
});

describe("permits and streams", () => {
  it("applies allow, then deny", () => {
    const perm = { allow: ["orders.>", "_INBOX.>"], deny: ["orders.admin.>"] };
    expect(permits(perm, "orders.new")).toBe(true);
    expect(permits(perm, "orders.admin.reset")).toBe(false);
    expect(permits(perm, "billing.new")).toBe(false);
    expect(permits({ deny: ["secret.*"] }, "anything.else")).toBe(true);
    expect(permits(undefined, "anything")).toBe(true);
  });

  it("finds the stream that stores a subject", () => {
    const streams = [
      { config: { name: "ORDERS", subjects: ["orders.>"] } },
      { config: { name: "AUDIT", subjects: ["audit.*"] } },
    ] as unknown as StreamInfoDto[];
    expect(streamFor(streams, "orders.eu.new")).toBe("ORDERS");
    expect(streamFor(streams, "audit.login")).toBe("AUDIT");
    expect(streamFor(streams, "audit.login.failed")).toBeUndefined();
  });
});

describe("parseHeaderLines", () => {
  it("parses headers and says which lines are skipped or wrong", () => {
    const r = parseHeaderLines("X-Id: 1\n\njust text\n: no name\nBad Name: x\nNats-Msg-Id:{{uuid}}");
    expect(r.headers).toEqual([
      { name: "X-Id", value: "1" },
      { name: "Nats-Msg-Id", value: "{{uuid}}" },
    ]);
    expect(r.issues).toEqual([
      { line: 3, message: "Line 3 has no ':' and is skipped.", blocking: false },
      { line: 4, message: "Line 4 has no header name and is skipped.", blocking: false },
      { line: 5, message: "Line 5: a header name can't contain spaces.", blocking: true },
    ]);
  });
});

describe("buildMessage", () => {
  it("fills header values too, with the same uuid as the body, and adds Content-Type", () => {
    const m = buildMessage(draft({ body: '{"id":"{{uuid}}"}', headers: "Nats-Msg-Id: {{uuid}}" }), messageValues([], 1, NOW));
    const id = (JSON.parse(m.text!) as { id: string }).id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.headers).toEqual([
      { name: "Nats-Msg-Id", value: id },
      { name: "Content-Type", value: "application/json" },
    ]);
    expect(m.added).toEqual(["Content-Type"]);
    expect(m.headerBytes).toBe("NATS/1.0\r\n".length + `Nats-Msg-Id: ${id}\r\n`.length + "Content-Type: application/json\r\n".length + 2);
  });

  it("keeps a Content-Type the developer set, and can leave it out", () => {
    const own = buildMessage(draft({ headers: "content-type: application/cloudevents+json" }), messageValues([], 1, NOW));
    expect(own.headers).toEqual([{ name: "content-type", value: "application/cloudevents+json" }]);
    const none = buildMessage(draft({ contentType: false }), messageValues([], 1, NOW));
    expect(none.headers).toEqual([]);
    expect(none.headerBytes).toBe(0);
  });

  it("encodes binary formats and reports bytes on the wire", () => {
    const v = messageValues([], 1, NOW);
    const hex = buildMessage(draft({ format: BodyFormat.Hex, body: "48 65 6c 6c 6f" }), v);
    expect(hex).toMatchObject({ payload: b64("Hello"), encoding: PayloadEncoding.Base64, text: undefined });
    expect(hex.bytes.length).toBe(5);
    expect(hex.headers).toEqual([]);
    const pb = buildMessage(draft({ format: BodyFormat.Proto, body: '{"1": 150}' }), v);
    expect(Array.from(pb.bytes)).toEqual([0x08, 0x96, 0x01]);
    const mp = buildMessage(draft({ format: BodyFormat.Msgpack, body: '{"n": {{seq}}}' }), v);
    expect(Array.from(mp.bytes)).toEqual([0x81, 0xa1, 0x6e, 0x01]);
  });

  it("refuses with a reason the developer can act on", () => {
    const v = messageValues([], 1, NOW);
    expect(() => buildMessage(draft({ format: BodyFormat.Hex, body: "4" }), v)).toThrow(DraftError);
    expect(() => buildMessage(draft({ format: BodyFormat.Base64, body: "abc" }), v)).toThrow(/multiple of 4/);
    expect(() => buildMessage(draft({ format: BodyFormat.Proto, body: "[1]" }), v)).toThrow(/object of field numbers/);
    expect(() => buildMessage(draft({ subject: "a.*" }), v)).toThrow(/wildcards/);
    expect(() => buildMessage(draft({ headers: "Bad Name: x" }), v)).toThrow(/can't contain spaces/);
  });
});

describe("parsePubAck", () => {
  const reply = (json: string): { payloadBase64: string; preview: string } => ({ payloadBase64: b64(json), preview: json });

  it("reads where the stream stored it", () => {
    expect(parsePubAck(reply('{"stream":"ORDERS","seq":42}'))).toEqual({ kind: "stored", stream: "ORDERS", seq: 42, duplicate: false });
    expect(parsePubAck(reply('{"stream":"ORDERS","seq":42,"duplicate":true}'))).toMatchObject({ duplicate: true });
  });

  it("reads a refusal, and anything else as some other reply", () => {
    expect(parsePubAck(reply('{"error":{"code":503,"err_code":10077,"description":"maximum messages exceeded"}}'))).toEqual({
      kind: "refused",
      description: "maximum messages exceeded",
      errCode: 10077,
    });
    // What a server really sends for a full stream: it names the stream too.
    expect(parsePubAck(reply('{"error":{"code":503,"err_code":10077,"description":"maximum messages exceeded"},"stream":"ORDERS","seq":0}'))).toMatchObject({
      kind: "refused",
      errCode: 10077,
    });
    expect(parsePubAck(reply("pong"))).toEqual({ kind: "other", preview: "pong" });
  });
});

describe("templates", () => {
  const t = { id: "t1", name: "T", subject: "a.b", mode: "publish", payload: "{}", encoding: PayloadEncoding.Utf8, headers: [], timeoutMs: 0 } as never;

  it("uses the saved format, or guesses one for older templates", () => {
    expect(formatOf({ format: BodyFormat.Msgpack, encoding: PayloadEncoding.Utf8, payload: "{}" })).toBe(BodyFormat.Msgpack);
    expect(formatOf({ encoding: PayloadEncoding.Base64, payload: "AA==" })).toBe(BodyFormat.Base64);
    expect(formatOf({ encoding: PayloadEncoding.Utf8, payload: '{"n": {{seq}}}' })).toBe(BodyFormat.Json);
    expect(formatOf({ encoding: PayloadEncoding.Utf8, payload: "hello" })).toBe(BodyFormat.Text);
  });

  it("notices when the draft no longer matches the template", () => {
    expect(matchesTemplate(t, draft({ subject: " a.b ", body: "{}", headers: "" }))).toBe(true);
    expect(matchesTemplate(t, draft({ subject: "a.b", body: "{ }", headers: "" }))).toBe(false);
    expect(matchesTemplate(t, draft({ subject: "a.b", body: "{}", headers: "", format: BodyFormat.Text }))).toBe(false);
  });
});

describe("natsPubCommand", () => {
  it("writes message 1 as a nats pub command, quoted for the shell", () => {
    const m = buildMessage(draft({ subject: "orders.new", body: `{"note":"it's"}`, headers: "X-Id: 7" }), messageValues([], 1, NOW));
    expect(natsPubCommand(m, { context: "local-dev", jetstream: true })).toBe(
      `nats --context local-dev pub -H X-Id:7 -H Content-Type:application/json --jetstream orders.new '{"note":"it'\\''s"}'`,
    );
  });

  it("switches CLI templates off when the text contains {{, and skips binary bodies", () => {
    const t = buildMessage(draft({ format: BodyFormat.Text, body: "literal {{ braces", contentType: false }), messageValues([], 1, NOW));
    expect(natsPubCommand(t, {})).toBe("nats pub --no-templates demo.subject 'literal {{ braces'");
    const bin = buildMessage(draft({ format: BodyFormat.Hex, body: "00" }), messageValues([], 1, NOW));
    expect(natsPubCommand(bin, {})).toBeNull();
  });
});

describe("a body written as JSON and sent as binary", () => {
  it.each([BodyFormat.Msgpack, BodyFormat.Proto])("sends the number that was typed, as %s", (format) => {
    const { bytes } = encodeBody(format, '{"1": 9007199254740993}');
    const seen = format === BodyFormat.Proto ? decodeProto(bytes) : JSON.stringify(decodeMsgpack(bytes));
    expect(seen).toContain("9007199254740993");
  });
});
