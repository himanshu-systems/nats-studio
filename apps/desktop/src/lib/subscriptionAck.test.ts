import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as { onmessage: (event: unknown) => void }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: tauri.invoke,
  Channel: class {
    onmessage: (event: unknown) => void = () => {};
    constructor() {
      tauri.channels.push(this);
    }
  },
}));

import { ipc } from "@bindings";

const message = (size: number) => ({ kind: "message", data: { size } });
const acks = () => tauri.invoke.mock.calls.filter(([command]) => command === "pubsub_ack").map(([, args]) => args.req);

beforeEach(() => {
  vi.useFakeTimers();
  tauri.channels.length = 0;
  tauri.invoke.mockReset();
  tauri.invoke.mockImplementation(async (command: string) =>
    command === "pubsub_subscribe" ? { subscriptionId: "sub-1" } : undefined,
  );
});
afterEach(() => vi.useRealTimers());

describe("subscription acknowledgements", () => {
  it("confirms what arrived, including before the id was known", async () => {
    const seen: unknown[] = [];
    const opening = ipc.pubsub.subscribe({ connectionId: "c", subject: "a" }, (e) => seen.push(e));
    const channel = tauri.channels[0]!;
    channel.onmessage(message(10));
    expect(acks()).toEqual([]);
    await opening;
    expect(acks()).toEqual([{ subscriptionId: "sub-1", messages: 1, bytes: 10 }]);

    channel.onmessage(message(3));
    channel.onmessage(message(4));
    await vi.advanceTimersByTimeAsync(100);
    expect(acks().at(-1)).toEqual({ subscriptionId: "sub-1", messages: 2, bytes: 7 });
    expect(seen).toHaveLength(3);
  });

  it("doesn't wait when a lot has arrived", async () => {
    await ipc.pubsub.subscribe({ connectionId: "c", subject: "a" }, () => {});
    const channel = tauri.channels[0]!;
    for (let i = 0; i < 200; i += 1) channel.onmessage(message(1));
    expect(acks()).toEqual([{ subscriptionId: "sub-1", messages: 200, bytes: 200 }]);
    channel.onmessage(message(2 * 1024 * 1024));
    expect(acks()).toHaveLength(2);
  });

  it("confirms a bucket watch's changes the same way", async () => {
    tauri.invoke.mockImplementation(async (command: string) =>
      command === "js_kv_watch" ? { subscriptionId: "watch-1" } : undefined,
    );
    await ipc.jetstream.kvWatch({ connectionId: "c", bucket: "b" }, () => {});
    tauri.channels[0]!.onmessage({ kind: "change", data: { valueBase64: "aGVsbG8=" } });
    tauri.channels[0]!.onmessage({ kind: "skipped", data: 5 });
    await vi.advanceTimersByTimeAsync(100);
    expect(acks()).toEqual([{ subscriptionId: "watch-1", messages: 1, bytes: 8 }]);
  });

  it("doesn't count events that aren't messages", async () => {
    await ipc.pubsub.subscribe({ connectionId: "c", subject: "a" }, () => {});
    tauri.channels[0]!.onmessage({ kind: "skipped", data: 5 });
    await vi.advanceTimersByTimeAsync(200);
    expect(acks()).toEqual([]);
  });
});
