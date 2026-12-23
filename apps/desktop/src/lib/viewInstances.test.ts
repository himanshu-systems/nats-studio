import { describe, expect, it } from "vitest";
import { instanceKey, keepInstances, type Instance } from "./viewInstances";

const kv = (connectionId: string | null): Instance => ({ view: "kv", connectionId });
const shared: Instance = { view: "connections", connectionId: null };

describe("kept views", () => {
  it("gives a connection's view its own instance, and shares the rest", () => {
    expect(instanceKey("kv", "a")).toBe("kv::a");
    expect(instanceKey("connections", "a")).toBe("connections");
  });

  it("adds the view in front and keeps those of other open connections", () => {
    const next = keepInstances({ "kv::a": kv("a"), connections: shared }, "kv::b", kv("b"), ["a", "b"]);
    expect(Object.keys(next).sort()).toEqual(["connections", "kv::a", "kv::b"]);
  });

  it("drops views of closed connections, and the placeholder from before connecting", () => {
    const next = keepInstances({ "kv::a": kv("a"), "kv::none": kv(null), connections: shared }, "kv::b", kv("b"), ["b"]);
    expect(Object.keys(next).sort()).toEqual(["connections", "kv::b"]);
  });

  it("changes nothing when there's nothing to change", () => {
    const mounted = { "kv::a": kv("a") };
    expect(keepInstances(mounted, "kv::a", kv("a"), ["a"])).toBe(mounted);
  });
});
