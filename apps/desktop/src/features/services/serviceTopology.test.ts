import { describe, expect, it } from "vitest";
import type { ConnInfoDto } from "@bindings";
import { address, connectionsByInstance, instanceKey, subjectMatches, subscribersOf } from "./serviceTopology";

function conn(cid: number, subs: string[], over: Partial<ConnInfoDto> = {}): ConnInfoDto {
  return {
    cid,
    kind: "Client",
    ip: "10.0.0.1",
    port: 4000 + cid,
    subscriptions: subs.length,
    inMsgs: 0,
    outMsgs: 0,
    inBytes: 0,
    outBytes: 0,
    uptime: "1m",
    pendingBytes: 0,
    subscriptionsList: subs,
    ...over,
  };
}

describe("connectionsByInstance", () => {
  it("finds the connection hosting each instance via its $SRV control subscriptions", () => {
    const a = conn(1, ["$SRV.PING", "$SRV.PING.orders", "$SRV.PING.orders.AAA", "$SRV.INFO.orders.AAA", "orders.create"]);
    const b = conn(2, ["$SRV.STATS.orders.BBB", "orders.create"]);
    const other = conn(3, ["telemetry.>"]);
    const map = connectionsByInstance([a, b, other]);

    expect(map.get(instanceKey("orders", "AAA"))?.cid).toBe(1);
    expect(map.get(instanceKey("orders", "BBB"))?.cid).toBe(2);
    expect(map.size).toBe(2);
  });

  it("does not confuse the service-wide subject with an instance", () => {
    // `$SRV.PING.orders` is name-level, not `<name>.<id>`.
    expect(connectionsByInstance([conn(1, ["$SRV.PING.orders"])]).size).toBe(0);
  });

  it("is empty when the server omitted subscription lists", () => {
    expect(connectionsByInstance([conn(1, [])]).size).toBe(0);
  });
});

describe("subjectMatches", () => {
  it.each([
    ["orders.create", "orders.create", true],
    ["orders.*", "orders.create", true],
    ["orders.*", "orders.create.eu", false],
    ["orders.>", "orders.create.eu", true],
    ["orders.>", "orders", false],
    [">", "anything.at.all", true],
    ["*.create", "orders.create", true],
    ["orders.create", "orders.cancel", false],
    ["orders.create.eu", "orders.create", false],
  ])("%s receives %s → %s", (pattern, subject, expected) => {
    expect(subjectMatches(pattern, subject)).toBe(expected);
  });

  it("matches a wildcard endpoint subject only literally", () => {
    expect(subjectMatches("orders.*", "orders.*")).toBe(true);
    expect(subjectMatches("orders.>", "orders.*")).toBe(false);
  });
});

describe("subscribersOf", () => {
  it("includes the instances and any plain or wildcard listener", () => {
    const svc = conn(1, ["orders.create"]);
    const tap = conn(2, ["orders.>"], { name: "nats-sub debug" });
    const unrelated = conn(3, ["billing.*"]);
    expect(subscribersOf([svc, tap, unrelated], "orders.create").map((c) => c.cid)).toEqual([1, 2]);
  });
});

describe("address", () => {
  it("formats IPv4 and brackets IPv6", () => {
    expect(address({ ip: "10.0.0.7", port: 4222 })).toBe("10.0.0.7:4222");
    expect(address({ ip: "::1", port: 4222 })).toBe("[::1]:4222");
  });
});
