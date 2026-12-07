import { describe, expect, it } from "vitest";
import { StreamDiscard, StreamRetention, StreamStorage, type ConsumerInfoDto, type StreamConfigDto } from "@bindings";
import { cliRecipe, consumerApiConfig, consumerConfigApi, consumerHealth, streamApiConfig } from "./jsModel";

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
