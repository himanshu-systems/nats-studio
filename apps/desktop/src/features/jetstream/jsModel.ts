import { StreamRetention, type ConsumerConfigDto, type ConsumerInfoDto, type StreamConfigDto } from "@bindings";

/**
 * Developer tooling for Streams / Consumers: the configs in the JetStream API's
 * own JSON shape (what `$JS.API.STREAM.CREATE` / `nats … --config` accept, not
 * the app's camelCase DTOs), a copy-paste CLI recipe, and consumer health.
 */

const NS_PER_MS = 1_000_000;

const RETENTION_API: Record<StreamRetention, string> = {
  [StreamRetention.Limits]: "limits",
  [StreamRetention.Interest]: "interest",
  [StreamRetention.WorkQueue]: "workqueue",
};

/** A stream config as JetStream API JSON. Unlimited limits are `-1`, durations are nanoseconds. */
export function streamApiConfig(c: StreamConfigDto): Record<string, unknown> {
  const out: Record<string, unknown> = {
    name: c.name,
    subjects: c.subjects,
    retention: RETENTION_API[c.retention] ?? c.retention,
    storage: c.storage,
    discard: c.discard,
    max_msgs: c.maxMessages ?? -1,
    max_bytes: c.maxBytes ?? -1,
    max_age: (c.maxAgeMs ?? 0) * NS_PER_MS,
    max_msg_size: c.maxMessageSize ?? -1,
    num_replicas: c.numReplicas || 1,
  };
  if (c.duplicateWindowMs !== undefined) out.duplicate_window = c.duplicateWindowMs * NS_PER_MS;
  if (c.description) out.description = c.description;
  return out;
}

const DELIVER_API: Record<string, string> = {
  all: "all",
  last: "last",
  new: "new",
  lastPerSubject: "last_per_subject",
  byStartSequence: "by_start_sequence",
  byStartTime: "by_start_time",
};

export interface ConsumerExport {
  config: Record<string, unknown>;
  /** Set when the listing doesn't carry everything needed to recreate it exactly. */
  caveat?: string;
}

/** A consumer config as JetStream API JSON, from what the consumer listing reports. */
export function consumerApiConfig(c: ConsumerInfoDto): ConsumerExport {
  const config: Record<string, unknown> = {};
  if (c.durableName) config.durable_name = c.durableName;
  else config.name = c.name;
  config.ack_policy = c.ackPolicy;
  let caveat: string | undefined;
  if (c.deliverPolicy === "byStartSequence" || c.deliverPolicy === "byStartTime") {
    // The listing doesn't include opt_start_seq / opt_start_time, and the API
    // rejects these policies without them, so export a valid config instead.
    config.deliver_policy = "all";
    caveat = `Created with deliver policy "${c.deliverPolicy}"; its start point isn't reported by the listing, so this exports "all". Add opt_start_seq or opt_start_time to replay from the same point.`;
  } else {
    config.deliver_policy = DELIVER_API[c.deliverPolicy] ?? c.deliverPolicy;
  }
  if (c.filterSubject) config.filter_subject = c.filterSubject;
  if (c.deliverSubject) config.deliver_subject = c.deliverSubject;
  return { config, caveat };
}

/** A consumer being created (the form's DTO) as JetStream API JSON. */
export function consumerConfigApi(c: ConsumerConfigDto): Record<string, unknown> {
  const out: Record<string, unknown> = {
    durable_name: c.durableName,
    ack_policy: c.ackPolicy,
    deliver_policy: DELIVER_API[c.deliverPolicy] ?? c.deliverPolicy,
  };
  if (c.optStartSeq !== undefined) out.opt_start_seq = c.optStartSeq;
  if (c.optStartTime !== undefined) out.opt_start_time = c.optStartTime;
  if (c.filterSubject) out.filter_subject = c.filterSubject;
  if (c.deliverSubject) out.deliver_subject = c.deliverSubject;
  if (c.deliverGroup) out.deliver_group = c.deliverGroup;
  if (c.maxDeliver !== undefined) out.max_deliver = c.maxDeliver;
  if (c.ackWaitSeconds !== undefined) out.ack_wait = c.ackWaitSeconds * 1_000_000_000;
  return out;
}

/** A self-contained shell recipe: write the config to a file, then `nats … add --config`. */
export function cliRecipe(kind: "stream" | "consumer", file: string, config: unknown, stream?: string): string {
  const cmd = kind === "stream" ? `nats stream add --config ${file}` : `nats consumer add ${stream} --config ${file}`;
  return `cat > ${file} <<'EOF'\n${JSON.stringify(config, null, 2)}\nEOF\n${cmd}`;
}

export type HealthLevel = "ok" | "info" | "warn";

export interface ConsumerHealth {
  level: HealthLevel;
  label: string;
  reason: string;
}

/**
 * A plain-language health verdict from the counters the server reports. It
 * describes the current snapshot; it can't see trends between polls.
 */
export function consumerHealth(c: ConsumerInfoDto): ConsumerHealth {
  const pending = c.numPending ?? 0;
  const ackPending = c.numAckPending ?? 0;
  const redelivered = c.numRedelivered ?? 0;
  const waiting = c.numWaiting ?? 0;
  const n = (v: number): string => v.toLocaleString();

  if (c.isPull && pending > 0 && ackPending === 0 && waiting === 0) {
    return {
      level: "warn",
      label: "No puller",
      reason: `${n(pending)} message(s) waiting and no client is pulling from this consumer.`,
    };
  }
  if (redelivered > 0) {
    return {
      level: "warn",
      label: "Redelivering",
      reason: `${n(redelivered)} message(s) redelivered: handlers are failing (nak) or acking after the ack wait.`,
    };
  }
  if (pending > 0 && ackPending > 0) {
    return { level: "info", label: "Processing", reason: `${n(ackPending)} in flight, ${n(pending)} still queued.` };
  }
  if (pending > 0) return { level: "info", label: "Backlog", reason: `${n(pending)} message(s) not yet delivered.` };
  if (ackPending > 0) return { level: "info", label: "In flight", reason: `${n(ackPending)} delivered, awaiting ack.` };
  return { level: "ok", label: "Caught up", reason: "Nothing pending or awaiting ack." };
}
