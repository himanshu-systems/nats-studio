import { describe, expect, it } from "vitest";
import type { ConnInfoDto, ConnzDto } from "@bindings";
import { clientRates, filterClients, fmtGoDuration, sortClients } from "./clientRates";

const conn = (cid: number, over: Partial<ConnInfoDto> = {}): ConnInfoDto => ({
  cid,
  kind: "Client",
  ip: "10.0.0.1",
  port: 40000 + cid,
  subscriptions: 1,
  inMsgs: 0,
  outMsgs: 0,
  inBytes: 0,
  outBytes: 0,
  uptime: "1m",
  pendingBytes: 0,
  subscriptionsList: [],
  ...over,
});
const snap = (now: string, connections: ConnInfoDto[]): ConnzDto => ({ now, numConnections: connections.length, total: connections.length, connections });

describe("clientRates", () => {
  it("divides each client's counter deltas by the server-clock interval", () => {
    const a = snap("2026-12-11T10:00:00Z", [conn(1, { inMsgs: 100, outBytes: 1000 }), conn(2)]);
    const b = snap("2026-12-11T10:00:02Z", [conn(1, { inMsgs: 300, outBytes: 5000 }), conn(3, { inMsgs: 50 })]);
    const r = clientRates(a, b);
    expect(r.get(1)).toEqual({ inMsgs: 100, outMsgs: 0, inBytes: 0, outBytes: 2000 });
    // Client 3 just connected: no rate until it has two samples.
    expect(r.has(3)).toBe(false);
  });

  it("skips a client whose counters went backwards, and a non-advancing clock", () => {
    const a = snap("2026-12-11T10:00:00Z", [conn(1, { inMsgs: 100 })]);
    expect(clientRates(a, snap("2026-12-11T10:00:01Z", [conn(1, { inMsgs: 5 })])).has(1)).toBe(false);
    expect(clientRates(a, snap("2026-12-11T10:00:00Z", [conn(1, { inMsgs: 200 })])).size).toBe(0);
  });
});

describe("sortClients and filterClients", () => {
  const conns = [conn(1, { name: "billing", subscriptions: 9 }), conn(2, { name: "api", pendingBytes: 5000 }), conn(3)];
  const rates = new Map([
    [1, { inMsgs: 1, outMsgs: 0, inBytes: 0, outBytes: 0 }],
    [3, { inMsgs: 20, outMsgs: 30, inBytes: 0, outBytes: 0 }],
  ]);

  it("puts the busiest first, and sorts by any column", () => {
    expect(sortClients(conns, rates, "activity").map((c) => c.cid)).toEqual([3, 1, 2]);
    expect(sortClients(conns, rates, "pending").map((c) => c.cid)).toEqual([2, 1, 3]);
    expect(sortClients(conns, rates, "subs").map((c) => c.cid)).toEqual([1, 2, 3]);
    expect(sortClients(conns, rates, "name").map((c) => c.cid)).toEqual([2, 1, 3]);
  });

  it("filters by name, address, account, user or subscribed subject", () => {
    const more = [conn(4, { account: "APP", authorizedUser: "alice", subscriptionsList: ["orders.>"] }), ...conns];
    expect(filterClients(more, "alice").map((c) => c.cid)).toEqual([4]);
    expect(filterClients(more, "ORDERS").map((c) => c.cid)).toEqual([4]);
    expect(filterClients(more, "10.0.0.1:40002").map((c) => c.cid)).toEqual([2]);
    expect(filterClients(more, " ")).toHaveLength(4);
  });
});

describe("fmtGoDuration", () => {
  it("rounds the server's round-trip times to something readable", () => {
    expect(fmtGoDuration("1.38506ms")).toBe("1.39 ms");
    expect(fmtGoDuration("329µs")).toBe("329 µs");
    expect(fmtGoDuration("1m2.5s")).toBe("62.5 s");
    expect(fmtGoDuration("0s")).toBe("0 ns");
    expect(fmtGoDuration("??")).toBe("??");
  });

  it("reads every Go unit and leaves anything else as it was", () => {
    expect(fmtGoDuration("1h2m")).toBe("3720 s");
    expect(fmtGoDuration("1.5us")).toBe("1.5 µs");
    expect(fmtGoDuration("750ns")).toBe("750 ns");
    expect(fmtGoDuration("2ms500µs")).toBe("2.5 ms");
    for (const bad of ["", "12", "ms", ".s", "1x", "1s junk", "1.2.3s"]) expect(fmtGoDuration(bad)).toBe(bad);
    // Linear time: a long run of digits with no unit returns at once.
    expect(fmtGoDuration("9".repeat(100_000))).toBe("9".repeat(100_000));
  });
});
