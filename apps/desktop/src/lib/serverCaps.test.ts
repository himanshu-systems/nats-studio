import { describe, expect, it } from "vitest";
import { parseVersion, serverCaps, versionAtLeast } from "./serverCaps";

describe("parseVersion / versionAtLeast", () => {
  it("parses plain, v-prefixed and pre-release versions", () => {
    expect(parseVersion("2.15.3")).toEqual([2, 15, 3]);
    expect(parseVersion("v2.12.0-RC.1")).toEqual([2, 12, 0]);
    expect(parseVersion("2.10")).toEqual([2, 10, 0]);
    expect(parseVersion("dev")).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });

  it("compares major.minor numerically, not as strings", () => {
    expect(versionAtLeast("2.9.25", "2.11")).toBe(false);
    expect(versionAtLeast("2.10.25", "2.11")).toBe(false);
    expect(versionAtLeast("2.11.0", "2.11")).toBe(true);
    expect(versionAtLeast("2.15.3", "2.14")).toBe(true);
    expect(versionAtLeast("3.0.0", "2.14")).toBe(true);
    expect(versionAtLeast(undefined, "2.11")).toBe(false);
  });
});

describe("serverCaps", () => {
  it("gates on version: a 2.10 server has none of the newer features", () => {
    const caps = serverCaps("2.10.25", 0);
    expect(caps.has("messageTrace")).toBe(false);
    expect(caps.has("consumerPause")).toBe(false);
  });

  it("a 2.12 server has 2.11 and 2.12 features but not 2.14 ones", () => {
    const caps = serverCaps("2.12.15", 2);
    expect(caps.has("messageTrace")).toBe(true);
    expect(caps.has("counters")).toBe(true);
    expect(caps.has("consumerReset")).toBe(false);
  });

  it("a reported API level below the feature's requirement narrows it", () => {
    // e.g. a 2.12 binary in a mixed cluster negotiating level 1.
    expect(serverCaps("2.12.0", 1).has("counters")).toBe(false);
    expect(serverCaps("2.12.0", 1).has("consumerPause")).toBe(true);
  });

  it("trusts the version when JetStream info isn't available", () => {
    expect(serverCaps("2.12.0").has("counters")).toBe(true);
    // level 0 on a 2.11+ server is inconsistent, so it doesn't veto.
    expect(serverCaps("2.11.0", 0).has("consumerPause")).toBe(true);
  });

  it("core features ignore the API level", () => {
    expect(serverCaps("2.11.0", 0).has("messageTrace")).toBe(true);
  });
});
