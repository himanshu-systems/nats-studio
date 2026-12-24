import { describe, expect, it } from "vitest";
import { StreamDiscard, StreamRetention, StreamStorage, type ConsumerInfoDto, type StreamConfigDto, type StreamInfoDto } from "@bindings";
import {
  cliRecipe,
  consumerApiConfig,
  consumerConfigApi,
  consumerEditDiff,
  consumerHealth,
  consumerToConfig,
  explainFetch,
  fetchNote,
  fetchTakesMessages,
  streamApiConfig,
  streamEditDiff,
  streamEditWarnings,
} from "./jsModel";

const stream = (over: Partial<StreamConfigDto> = {}): StreamConfigDto => ({
  name: "ORDERS",
  subjects: ["orders.>"],
  retention: StreamRetention.WorkQueue,
  storage: StreamStorage.File,
  discard: StreamDiscard.Old,
  numReplicas: 1,
  ...over,
});

const consumer = (over: Partial<ConsumerInfoDto> = {}): ConsumerInfoDto => ({
  name: "worker",
  streamName: "ORDERS",
  durableName: "worker",
  isPull: true,
  deliverPolicy: "all",
  ackPolicy: "explicit",
  numPending: 0,
  numAckPending: 0,
  numRedelivered: 0,
  numWaiting: 0,
  ackFloorStreamSeq: 0,
  deliveredStreamSeq: 0,
  ...over,
});

describe("streamApiConfig", () => {
  it("uses JetStream API names, -1 for unlimited and nanoseconds for durations", () => {
    expect(
      streamApiConfig(stream({ maxAgeMs: 7 * 86_400_000, duplicateWindowMs: 120_000, description: "orders" })),
    ).toEqual({
      name: "ORDERS",
      subjects: ["orders.>"],
      retention: "workqueue",
      storage: "file",
      discard: "old",
      max_msgs: -1,
      max_bytes: -1,
      max_age: 604_800_000_000_000,
      max_msg_size: -1,
      num_replicas: 1,
      duplicate_window: 120_000_000_000,
      description: "orders",
    });
  });
});

describe("consumerApiConfig", () => {
  it("maps policies to API names", () => {
    const { config, caveat } = consumerApiConfig(
      consumer({ deliverPolicy: "lastPerSubject", filterSubject: "orders.eu.*" }),
    );
    expect(config).toEqual({
      durable_name: "worker",
      ack_policy: "explicit",
      deliver_policy: "last_per_subject",
      filter_subject: "orders.eu.*",
    });
    expect(caveat).toBeUndefined();
  });

  it("exports the exact start point when the listing reports it", () => {
    const { config, caveat } = consumerApiConfig(
      consumer({ deliverPolicy: "byStartSequence", optStartSeq: 42, maxDeliver: 5, ackWaitSeconds: 30, maxAckPending: 100 }),
    );
    expect(caveat).toBeUndefined();
    expect(config).toMatchObject({
      deliver_policy: "by_start_sequence",
      opt_start_seq: 42,
      max_deliver: 5,
      ack_wait: 30_000_000_000,
      max_ack_pending: 100,
    });
  });

  it("exports a valid config with a caveat when the start point is unknown", () => {
    const { config, caveat } = consumerApiConfig(consumer({ deliverPolicy: "byStartSequence" }));
    expect(config.deliver_policy).toBe("all");
    expect(caveat).toMatch(/opt_start_seq/);
  });

  it("keeps push delivery and names ephemerals by name", () => {
    const { config } = consumerApiConfig(
      consumer({ durableName: undefined, name: "eph1", isPull: false, deliverSubject: "out.orders" }),
    );
    expect(config).toMatchObject({ name: "eph1", deliver_subject: "out.orders" });
    expect(config).not.toHaveProperty("durable_name");
  });
});

describe("cliRecipe", () => {
  it("writes the config and creates from it", () => {
    const s = cliRecipe("consumer", "worker.json", { a: 1 }, "ORDERS");
    expect(s).toBe(`cat > worker.json <<'EOF'\n{\n  "a": 1\n}\nEOF\nnats consumer add ORDERS --config worker.json`);
  });
});

describe("consumerHealth", () => {
  it("flags a pull consumer with backlog and nobody pulling", () => {
    expect(consumerHealth(consumer({ numPending: 40 })).label).toBe("No puller");
  });
  it("flags redeliveries", () => {
    expect(consumerHealth(consumer({ numRedelivered: 3, numWaiting: 1 })).level).toBe("warn");
  });
  it("reports progress states as info", () => {
    expect(consumerHealth(consumer({ numPending: 5, numAckPending: 2 })).label).toBe("Processing");
    expect(consumerHealth(consumer({ numPending: 5, numWaiting: 1 })).label).toBe("Backlog");
    expect(consumerHealth(consumer({ numAckPending: 2 })).label).toBe("In flight");
  });
  it("is ok when caught up", () => {
    expect(consumerHealth(consumer()).level).toBe("ok");
  });
  it("doesn't call a push consumer's backlog 'no puller'", () => {
    expect(consumerHealth(consumer({ isPull: false, numPending: 9 })).label).toBe("Backlog");
  });
});

describe("consumerConfigApi", () => {
  it("maps the create form's DTO, including start point and ack wait in nanoseconds", () => {
    expect(
      consumerConfigApi({
        durableName: "replay",
        ackPolicy: "explicit",
        deliverPolicy: "byStartSequence",
        optStartSeq: 233,
        filterSubject: "orders.>",
        maxDeliver: 5,
        ackWaitSeconds: 30,
      }),
    ).toEqual({
      durable_name: "replay",
      ack_policy: "explicit",
      deliver_policy: "by_start_sequence",
      opt_start_seq: 233,
      filter_subject: "orders.>",
      max_deliver: 5,
      ack_wait: 30_000_000_000,
    });
  });
});

describe("editing", () => {
  const fmt = { bytes: (n: number) => `${n}B`, duration: (n: number) => `${n}ms` };
  const info = (over: Partial<StreamInfoDto["state"]> = {}, cfg: Partial<StreamConfigDto> = {}): StreamInfoDto => ({
    config: stream({ retention: StreamRetention.Limits, ...cfg }),
    state: { messages: 1000, bytes: 4096, firstSeq: 1, lastSeq: 1000, consumerCount: 0, numSubjects: 1, numDeleted: 0, ...over },
    createdRfc3339: "2026-01-01T00:00:00Z",
  });

  it("lists only the fields that changed", () => {
    const before = stream();
    expect(streamEditDiff(before, { ...before }, fmt)).toEqual([]);
    const diff = streamEditDiff(before, { ...before, maxMessages: 500, description: "x" }, fmt);
    expect(diff).toEqual([
      { label: "Description", from: "—", to: "x" },
      { label: "Max messages", from: "unlimited", to: "500" },
    ]);
  });

  it("warns when lowered limits will delete stored messages", () => {
    const i = info();
    expect(streamEditWarnings(i, { ...i.config })).toEqual([]);
    const w = streamEditWarnings(i, { ...i.config, maxMessages: 100, maxBytes: 1024, maxAgeMs: 60_000 });
    expect(w).toHaveLength(3);
    expect(w[0]).toMatch(/oldest 900 will be deleted/);
    // Raising a limit is harmless.
    expect(streamEditWarnings(i, { ...i.config, maxMessages: 5000 })).toEqual([]);
  });

  it("prefills a consumer form from the listing and diffs it", () => {
    const c = consumer({ maxDeliver: 5, ackWaitSeconds: 30, maxAckPending: 1000, filterSubject: "orders.>" });
    const before = consumerToConfig(c);
    expect(before).toMatchObject({ durableName: "worker", maxDeliver: 5, ackWaitSeconds: 30, filterSubject: "orders.>" });
    expect(consumerEditDiff(before, { ...before })).toEqual([]);
    expect(consumerEditDiff(before, { ...before, maxDeliver: undefined, ackWaitSeconds: 60 })).toEqual([
      { label: "Max deliver", from: "5", to: "unlimited" },
      { label: "Ack wait", from: "30s", to: "60s" },
    ]);
  });
});

describe("what a fetch does", () => {
  it("takes the messages only when the consumer won't deliver them again", () => {
    expect(fetchTakesMessages(consumer({ ackPolicy: "none" }))).toBe(true);
    expect(fetchTakesMessages(consumer({ maxDeliver: 1 }))).toBe(true);
    expect(fetchTakesMessages(consumer({ ackPolicy: "all", maxDeliver: 5 }))).toBe(false);
    expect(fetchNote(consumer({ maxDeliver: 5 }))).toMatch(/come back after the ack wait.*5 delivery attempts/);
  });

  it("doesn't promise a redelivery that won't happen", () => {
    expect(explainFetch(consumer({ numPending: 0, numAckPending: 3, maxDeliver: 1 }), 10, 0)?.detail).toMatch(/don't come back/);
  });
});

describe("explainFetch", () => {
  it("explains a fetch blocked by max ack pending", () => {
    const e = explainFetch(consumer({ numPending: 15, numAckPending: 5, maxAckPending: 5, ackWaitSeconds: 30 }), 10, 0);
    expect(e?.tone).toBe("warn");
    expect(e?.title).toMatch(/5 of 5 allowed messages are waiting for an ack/);
    expect(e?.detail).toMatch(/15 more are queued.*30s/);
  });

  it("says when everything is delivered but unacked, or fully caught up", () => {
    expect(explainFetch(consumer({ numPending: 0, numAckPending: 3 }), 10, 0)?.title).toMatch(/3 message\(s\) delivered and waiting/);
    expect(explainFetch(consumer({ numPending: 0, numAckPending: 0 }), 10, 0)?.title).toBe("Caught up");
  });

  it("is silent for a full batch, and passes the server's own reason through", () => {
    expect(explainFetch(consumer({ numPending: 50 }), 10, 10)).toBeNull();
    expect(explainFetch(consumer(), 10, 2, "leadership change")?.detail).toBe("leadership change");
  });
});

describe("Message Browser empty states", () => {
  it("explains an empty work-queue or interest stream by its retention", async () => {
    const { emptyReason } = await import("./MessageBrowserView");
    const info = (retention: StreamRetention, messages: number): StreamInfoDto => ({
      config: stream({ retention }),
      state: { messages, bytes: 0, firstSeq: 11, lastSeq: 10, consumerCount: 1, numSubjects: 0, numDeleted: 0 },
      createdRfc3339: "2026-01-01T00:00:00Z",
    });
    expect(emptyReason(info(StreamRetention.WorkQueue, 0), 1, 10)).toMatch(/removed as soon as a consumer acks/);
    expect(emptyReason(info(StreamRetention.Interest, 0), 1, 10)).toMatch(/every consumer has acked/);
    expect(emptyReason(info(StreamRetention.Limits, 5), 11, 10)).toBe("Nothing after #10 yet.");
  });
});
