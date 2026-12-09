import { describe, expect, it } from "vitest";
import type { ConnzDto, VarzDto } from "@bindings";
import {
  computeRates,
  fmtByteRate,
  fmtCpu,
  fmtInt,
  fmtMsgRate,
  fmtPerSec,
  niceAxis,
  parseServerTime,
  trafficSample,
  type TrafficSample,
} from "./monitorMetrics";

function varz(over: Partial<VarzDto> = {}): VarzDto {
  return {
    serverName: "nats-studio-dev",
    version: "2.15.3",
    start: "2026-12-09T15:42:02.573815798Z",
    now: "2026-12-09T16:42:15.79514225Z",
    connections: 5,
    totalConnections: 55,
    maxConnections: 1000,
    routes: 0,
    leafnodes: 0,
    inMsgs: 20009,
    outMsgs: 23431,
    inBytes: 114926,
    outBytes: 1388350,
    inClientMsgs: 20009,
    outClientMsgs: 23431,
    inClientBytes: 114926,
    outClientBytes: 1388350,
    slowConsumers: 0,
    subscriptions: 96,
    uptime: "1h0m13s",
    cpu: 14,
    mem: 22458368,
    cores: 12,
    jetstream: { memory: 0, storage: 300476, maxMemory: 268435456, maxStorage: 2147483648, apiTotal: 885, apiErrors: 12 },
    ...over,
  };
}

const sample = (atMs: number, n: number, start = "s1"): TrafficSample => ({
  atMs,
  start,
  source: "server",
  inMsgs: n,
  outMsgs: 2 * n,
  inBytes: 100 * n,
  outBytes: 200 * n,
});

describe("parseServerTime", () => {
  it("parses Go's nanosecond RFC 3339 timestamps to the millisecond", () => {
    expect(parseServerTime("2026-12-09T16:42:15.79514225Z")).toBe(Date.UTC(2026, 11, 9, 16, 42, 15, 795));
    expect(parseServerTime("2026-12-09T16:42:15Z")).toBe(Date.UTC(2026, 11, 9, 16, 42, 15));
    expect(parseServerTime("garbage")).toBeNaN();
    expect(parseServerTime(undefined)).toBeNaN();
  });
});

describe("trafficSample", () => {
  it("uses /varz client-only counters and the server clock", () => {
    const s = trafficSample(varz({ inMsgs: 999_999, inClientMsgs: 20009 }))!;
    expect(s.source).toBe("server");
    expect(s.inMsgs).toBe(20009); // not in_msgs, which includes route traffic
    expect(s.atMs).toBe(Date.UTC(2026, 11, 9, 16, 42, 15, 795));
  });

  it("falls back to summing /connz (with its own clock) on servers without client counters", () => {
    const connz: ConnzDto = {
      now: "2026-12-09T16:42:16Z",
      numConnections: 2,
      total: 2,
      connections: [
        { cid: 1, kind: "Client", ip: "", port: 0, subscriptions: 0, inMsgs: 10, outMsgs: 1, inBytes: 100, outBytes: 10, uptime: "", pendingBytes: 0, subscriptionsList: [] },
        { cid: 2, kind: "Client", ip: "", port: 0, subscriptions: 0, inMsgs: 5, outMsgs: 2, inBytes: 50, outBytes: 20, uptime: "", pendingBytes: 0, subscriptionsList: [] },
      ],
    };
    const old = varz({ inClientMsgs: undefined, outClientMsgs: undefined, inClientBytes: undefined, outClientBytes: undefined });
    expect(trafficSample(old)).toBeNull();
    const s = trafficSample(old, connz)!;
    expect(s.source).toBe("connections");
    expect(s.inMsgs).toBe(15);
    expect(s.atMs).toBe(Date.UTC(2026, 11, 9, 16, 42, 16));
  });
});

describe("computeRates", () => {
  it("divides by the server-clock interval, not a nominal 1 s", () => {
    // 3000 messages over 1.5 s of server time is 2000 msg/s, not 3000.
    const r = computeRates(sample(10_000, 1000), sample(11_500, 4000));
    expect(r).toEqual({ kind: "ok", dtSec: 1.5, rates: { inMsgs: 2000, outMsgs: 4000, inBytes: 200_000, outBytes: 400_000 } });
  });

  it("restarts the baseline on server restart instead of producing a negative or clamped rate", () => {
    expect(computeRates(sample(10_000, 5000, "s1"), sample(11_000, 10, "s2"))).toEqual({ kind: "reset" });
  });

  it("treats a counter going backwards as a reset", () => {
    const prev = sample(10_000, 5000);
    expect(computeRates(prev, { ...sample(11_000, 6000), inMsgs: 10 })).toEqual({ kind: "reset" });
  });

  it("refuses to average over a long pause", () => {
    expect(computeRates(sample(0, 0), sample(60_000, 6000))).toEqual({ kind: "stale" });
  });

  it("ignores a repeated snapshot", () => {
    expect(computeRates(sample(5000, 1), sample(5000, 1))).toEqual({ kind: "duplicate" });
  });
});

describe("formatting", () => {
  it("keeps trickle rates visible instead of rounding them to zero", () => {
    expect(fmtPerSec(0)).toBe("0");
    expect(fmtPerSec(0.33)).toBe("0.3");
    expect(fmtPerSec(0.01)).toBe("<0.1");
    expect(fmtPerSec(2)).toBe("2");
    expect(fmtPerSec(2993.1)).toBe("2,993");
    expect(fmtPerSec(12_345)).toBe("12.3k");
    expect(fmtPerSec(2_500_000)).toBe("2.5M");
    expect(fmtMsgRate(-5)).toBe("0 msg/s");
  });

  it("formats byte rates in binary units", () => {
    expect(fmtByteRate(0)).toBe("0 B/s");
    expect(fmtByteRate(0.4)).toBe("<1 B/s");
    expect(fmtByteRate(299_308)).toBe("292 KiB/s");
    expect(fmtByteRate(1536)).toBe("1.5 KiB/s");
  });

  it("formats integers locale-independently", () => {
    expect(fmtInt(93075)).toBe("93,075");
  });

  it("reports CPU per core and as a share of the host", () => {
    expect(fmtCpu(14, 12)).toEqual({ perCore: "14%", share: "1.2% of 12 cores" });
    expect(fmtCpu(1150, 12)).toEqual({ perCore: "1150%", share: "96% of 12 cores" });
    expect(fmtCpu(0.5, 0)).toEqual({ perCore: "0.5%", share: null });
  });
});

describe("niceAxis", () => {
  it("puts gridlines on round numbers covering the max", () => {
    expect(niceAxis(2993)).toEqual({ top: 3000, ticks: [3000, 2000, 1000, 0] });
    expect(niceAxis(101).top).toBe(150);
    expect(niceAxis(101).ticks).toEqual([150, 100, 50, 0]);
  });

  it("uses KiB/MiB-round steps for byte series", () => {
    const { top, ticks } = niceAxis(299_308, 3, "binary");
    expect(top).toBe(300 * 1024);
    expect(ticks).toEqual([300 * 1024, 200 * 1024, 100 * 1024, 0]);
  });

  it("gives an idle series a small honest axis, not 2/1/1/0", () => {
    expect(niceAxis(0).ticks).toEqual([3, 2, 1, 0]);
    expect(niceAxis(0.4).ticks).toEqual([0.6, 0.4, 0.2, 0]);
    expect(niceAxis(0, 3, "binary").ticks).toEqual([3, 2, 1, 0]);
  });
});
