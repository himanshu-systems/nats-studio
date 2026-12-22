import { describe, expect, it } from "vitest";
import { IdentitySource, type SessionIdentityDto } from "@bindings";
import { covers, predict, suggestTrySubject, trySubjectError, verdict, type TryResult } from "./accessTryModel";

const alice = {
  source: IdentitySource.Server,
  user: "alice",
  account: "APP",
  publish: { allow: ["$JS.API.INFO", "demo.>", "orders.>"], deny: [] },
  subscribe: { allow: ["demo.>", "orders.*", "_INBOX.>"], deny: ["orders.secret"] },
  checks: [],
} as unknown as SessionIdentityDto;

describe("covers", () => {
  it("is true only when the whole subscription is inside the pattern", () => {
    expect(covers("orders.>", "orders.new")).toBe(true);
    expect(covers("orders.>", "orders.*")).toBe(true);
    expect(covers("orders.>", "orders.eu.>")).toBe(true);
    expect(covers("orders.*", "orders.new")).toBe(true);
    expect(covers("orders.*", "orders.>")).toBe(false);
    expect(covers("orders.new", "orders.*")).toBe(false);
    expect(covers("orders.>", "orders")).toBe(false);
    expect(covers(">", "anything.at.all")).toBe(true);
  });
});

describe("predict", () => {
  it("reads publish and subscribe permissions separately", () => {
    expect(predict(alice, "publish", "orders.new")).toBe("allowed");
    expect(predict(alice, "publish", "billing.x")).toBe("refused");
    expect(predict(alice, "subscribe", "orders.new")).toBe("allowed");
    expect(predict(alice, "subscribe", "orders.>")).toBe("refused");
    expect(predict(alice, "subscribe", "orders.secret")).toBe("refused");
  });
  it("is unknown when the server didn't say", () => {
    expect(predict(undefined, "publish", "x")).toBe("unknown");
    expect(predict({ ...alice, source: IdentitySource.Unknown }, "publish", "x")).toBe("unknown");
  });
  it("allows everything when there are no limits", () => {
    expect(predict({ ...alice, publish: undefined }, "publish", "any.thing")).toBe("allowed");
  });
});

describe("subjects to try", () => {
  it("suggests one inside the first application subject", () => {
    expect(suggestTrySubject(alice)).toBe("demo.access-check");
    expect(suggestTrySubject({ ...alice, publish: { allow: ["orders.*"], deny: [] } })).toBe("orders.test");
    expect(suggestTrySubject(undefined)).toBe("demo.access-check");
  });
  it("lets wildcards be subscribed to but not published to", () => {
    expect(trySubjectError("subscribe", "orders.>")).toBeNull();
    expect(trySubjectError("publish", "orders.>")).toMatch(/wildcards/);
    expect(trySubjectError("subscribe", "orders.>.x")).toMatch(/last part/);
    expect(trySubjectError("subscribe", "a..b")).toMatch(/empty parts/);
  });
});

describe("verdict", () => {
  const r = (over: Partial<TryResult>): TryResult => ({ id: 1, op: "publish", subject: "x", ok: true, predicted: "allowed", at: 0, ...over });
  it("says whether the server agreed with the permissions", () => {
    expect(verdict(r({}))).toBe("Accepted, as your permissions say.");
    expect(verdict(r({ ok: false, predicted: "refused" }))).toBe("Refused, as your permissions say.");
    expect(verdict(r({ ok: false }))).toMatch(/^Refused, although/);
    expect(verdict(r({ predicted: "unknown" }))).toBe("The server accepted it.");
    expect(verdict(r({ ok: false, failed: true }))).toMatch(/Couldn't tell/);
  });
});
