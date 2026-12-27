import {
  StreamRetention,
  type ConsumerConfigDto,
  type ConsumerInfoDto,
  type StreamConfigDto,
  type StreamInfoDto,
} from "@bindings";
import { fmtDuration } from "./jsFormat";
import { plural } from "../../lib/words";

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
  const startUnknown =
    (c.deliverPolicy === "byStartSequence" && c.optStartSeq === undefined) ||
    (c.deliverPolicy === "byStartTime" && c.optStartTime === undefined);
  if (startUnknown) {
    // The API rejects these policies without a start point, so export a valid config instead.
    config.deliver_policy = "all";
    caveat = `Created with deliver policy "${c.deliverPolicy}"; its start point isn't reported, so this exports "all". Add opt_start_seq or opt_start_time to replay from the same point.`;
  } else {
    config.deliver_policy = DELIVER_API[c.deliverPolicy] ?? c.deliverPolicy;
    if (c.deliverPolicy === "byStartSequence") config.opt_start_seq = c.optStartSeq;
    if (c.deliverPolicy === "byStartTime") config.opt_start_time = c.optStartTime;
  }
  if (c.filterSubject) config.filter_subject = c.filterSubject;
  else if (c.filterSubjects?.length) config.filter_subjects = c.filterSubjects;
  if (c.deliverSubject) config.deliver_subject = c.deliverSubject;
  if (c.deliverGroup) config.deliver_group = c.deliverGroup;
  if (c.maxDeliver !== undefined) config.max_deliver = c.maxDeliver;
  if (c.ackWaitSeconds !== undefined) config.ack_wait = c.ackWaitSeconds * 1_000_000_000;
  if (c.maxAckPending !== undefined) config.max_ack_pending = c.maxAckPending;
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
  if (c.maxAckPending !== undefined) out.max_ack_pending = c.maxAckPending;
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
/** Every subject a consumer filters on; empty = all of the stream's. */
export function consumerFilters(c: ConsumerInfoDto): string[] {
  if (c.filterSubjects?.length) return c.filterSubjects;
  return c.filterSubject ? [c.filterSubject] : [];
}

export function consumerHealth(c: ConsumerInfoDto): ConsumerHealth {
  const pending = c.numPending ?? 0;
  const ackPending = c.numAckPending ?? 0;
  const redelivered = c.numRedelivered ?? 0;
  const waiting = c.numWaiting ?? 0;
  const n = (v: number): string => v.toLocaleString();

  // Paused first: nobody being served is then expected, not a fault.
  if (c.paused) {
    const left = c.pauseRemainingSeconds ? ` for another ${fmtDuration(c.pauseRemainingSeconds * 1000)}` : "";
    const queued = pending > 0 ? ` ${plural(pending, "message")} waiting.` : "";
    return { level: "info", label: "Paused", reason: `Delivery is paused${left}.${queued}` };
  }
  if (c.isPull && pending > 0 && ackPending === 0 && waiting === 0) {
    return {
      level: "warn",
      label: "No puller",
      reason: `${plural(pending, "message")} waiting and no client is pulling from this consumer.`,
    };
  }
  if (redelivered > 0) {
    return {
      level: "warn",
      label: "Redelivering",
      reason: `${plural(redelivered, "message")} redelivered: handlers are failing (nak) or acking after the ack wait.`,
    };
  }
  if (pending > 0 && ackPending > 0) {
    return { level: "info", label: "Processing", reason: `${n(ackPending)} in flight, ${n(pending)} still queued.` };
  }
  if (pending > 0) return { level: "info", label: "Backlog", reason: `${plural(pending, "message")} not yet delivered.` };
  if (ackPending > 0) return { level: "info", label: "In flight", reason: `${n(ackPending)} delivered, awaiting ack.` };
  return { level: "ok", label: "Caught up", reason: "Nothing pending or awaiting ack." };
}

// --- Editing ----------------------------------------------------------------

/** One changed field in an edit, already formatted for display. */
export interface FieldChange {
  label: string;
  from: string;
  to: string;
}

type Fmt<T> = (v: T) => string;

function change<T>(out: FieldChange[], label: string, a: T, b: T, fmt: Fmt<T>): void {
  const from = fmt(a);
  const to = fmt(b);
  if (from !== to) out.push({ label, from, to });
}

const orUnlimited =
  (fmt: Fmt<number>): Fmt<number | undefined> =>
  (v) =>
    v === undefined || v <= 0 ? "unlimited" : fmt(v);

/** What an edit changes, field by field. Empty = nothing to save. */
export function streamEditDiff(
  before: StreamConfigDto,
  after: StreamConfigDto,
  fmt: { bytes: Fmt<number>; duration: Fmt<number> },
): FieldChange[] {
  const out: FieldChange[] = [];
  change(out, "Subjects", before.subjects, after.subjects, (v) => v.join(", "));
  change(out, "Description", before.description, after.description, (v) => v || "—");
  change(out, "Retention", before.retention, after.retention, (v) => v);
  change(out, "When full", before.discard, after.discard, (v) => `discard ${v}`);
  change(out, "Replicas", before.numReplicas || 1, after.numReplicas || 1, (v) => `R${v}`);
  change(out, "Max messages", before.maxMessages, after.maxMessages, orUnlimited((v) => v.toLocaleString()));
  change(out, "Max size", before.maxBytes, after.maxBytes, orUnlimited(fmt.bytes));
  change(out, "Max age", before.maxAgeMs, after.maxAgeMs, orUnlimited(fmt.duration));
  change(out, "Max message size", before.maxMessageSize, after.maxMessageSize, orUnlimited(fmt.bytes));
  change(out, "Duplicate window", before.duplicateWindowMs, after.duplicateWindowMs, (v) =>
    v === undefined || v <= 0 ? "server default" : fmt.duration(v),
  );
  return out;
}

/**
 * Consequences of an edit the user should see before saving: limits lowered
 * below what the stream holds now are enforced at once, deleting messages.
 */
export function streamEditWarnings(info: StreamInfoDto, after: StreamConfigDto): string[] {
  const out: string[] = [];
  const msgs = info.state.messages ?? 0;
  const bytes = info.state.bytes ?? 0;
  if (after.maxMessages !== undefined && after.maxMessages < msgs) {
    out.push(`The stream holds ${msgs.toLocaleString()} messages; the oldest ${(msgs - after.maxMessages).toLocaleString()} will be deleted as soon as you save.`);
  }
  if (after.maxBytes !== undefined && after.maxBytes < bytes) {
    out.push("The stream is larger than the new max size; the oldest messages will be deleted as soon as you save.");
  }
  const beforeAge = info.config.maxAgeMs;
  if (after.maxAgeMs !== undefined && (beforeAge === undefined || after.maxAgeMs < beforeAge)) {
    out.push("Messages older than the new max age will be deleted as soon as you save.");
  }
  if (info.config.retention !== after.retention && after.retention === StreamRetention.Interest) {
    out.push("With interest retention, messages no consumer still needs are deleted. Messages with no consumers at all are removed right away.");
  }
  if ((after.numReplicas || 1) !== (info.config.numReplicas || 1)) {
    out.push("Changing replicas moves data between servers; it needs a cluster with enough JetStream nodes.");
  }
  return out;
}

/** Prefill a consumer edit form's DTO from what the listing reports. */
export function consumerToConfig(c: ConsumerInfoDto): ConsumerConfigDto {
  return {
    durableName: c.durableName ?? c.name,
    filterSubject: c.filterSubject,
    ackPolicy: c.ackPolicy,
    deliverPolicy: c.deliverPolicy,
    optStartSeq: c.optStartSeq,
    optStartTime: c.optStartTime,
    deliverSubject: c.deliverSubject,
    deliverGroup: c.deliverGroup,
    maxDeliver: c.maxDeliver,
    ackWaitSeconds: c.ackWaitSeconds,
    maxAckPending: c.maxAckPending,
  };
}

/** What a consumer edit changes, field by field. Empty = nothing to save. */
export function consumerEditDiff(before: ConsumerConfigDto, after: ConsumerConfigDto): FieldChange[] {
  const out: FieldChange[] = [];
  change(out, "Filter subject", before.filterSubject, after.filterSubject, (v) => v || "all subjects");
  change(out, "Max deliver", before.maxDeliver, after.maxDeliver, orUnlimited((v) => v.toLocaleString()));
  change(out, "Ack wait", before.ackWaitSeconds, after.ackWaitSeconds, (v) => (v ? `${v}s` : "server default"));
  change(out, "Max ack pending", before.maxAckPending, after.maxAckPending, (v) =>
    v === undefined || v <= 0 ? "server default" : v.toLocaleString(),
  );
  change(out, "Deliver subject", before.deliverSubject, after.deliverSubject, (v) => v || "—");
  change(out, "Queue group", before.deliverGroup, after.deliverGroup, (v) => v || "—");
  return out;
}

// --- Consumer Lab -----------------------------------------------------------

/** Why a pull fetch returned fewer messages than asked for, in plain words. */
export interface FetchExplanation {
  tone: "info" | "warn";
  title: string;
  detail: string;
}

/**
 * Explain a short fetch from the consumer's counters (read after the fetch).
 * The server doesn't say why it stopped delivering in the common cases, e.g.
 * max ack pending reached: it just lets the wait expire.
 */
/**
 * With no acks, or a single delivery, the server never sends a message twice,
 * so a fetch takes it from whoever it was meant for. A read-only connection
 * may not do that (the backend's `fetch_access` enforces it).
 */
export function fetchTakesMessages(info: Pick<ConsumerInfoDto, "ackPolicy" | "maxDeliver">): boolean {
  return info.ackPolicy === "none" || info.maxDeliver === 1;
}

/** What becomes of fetched messages, for the line beside the Fetch button. */
export function fetchNote(info: Pick<ConsumerInfoDto, "ackPolicy" | "maxDeliver">): string {
  if (info.ackPolicy === "none") return "This consumer asks for no acks: what you fetch counts as done and isn't sent again.";
  if (info.maxDeliver === 1) return "One delivery each: what you fetch isn't sent again, even if you don't ack it.";
  const held = "Fetched messages stay unacked until you act on them; unacked ones come back after the ack wait.";
  return info.maxDeliver ? `${held} Each fetch is one of their ${info.maxDeliver} delivery attempts.` : held;
}

export function explainFetch(
  info: ConsumerInfoDto,
  requested: number,
  received: number,
  stoppedReason?: string,
): FetchExplanation | null {
  if (stoppedReason) {
    return { tone: "warn", title: "The server ended the fetch early", detail: stoppedReason };
  }
  if (received >= requested) return null;
  const pending = info.numPending ?? 0;
  const ackPending = info.numAckPending ?? 0;
  const max = info.maxAckPending;
  const wait = info.ackWaitSeconds ? `${info.ackWaitSeconds}s` : "the ack wait";
  const n = (v: number): string => v.toLocaleString();
  const once = info.maxDeliver === 1;
  if (max !== undefined && max > 0 && ackPending >= max && pending > 0) {
    return {
      tone: "warn",
      title: `Delivery paused: ${n(ackPending)} of ${n(max)} allowed messages are waiting for an ack`,
      detail: `${n(pending)} more are queued, but the server stops handing out messages once "max ack pending" is reached. Ack, nak or term the messages you fetched, or wait ${wait} for ${once ? "the server to give up on them" : "unacked ones to be redelivered"}.`,
    };
  }
  if (pending === 0 && ackPending > 0) {
    return {
      tone: "info",
      title: `Nothing new: ${plural(ackPending, "message")} delivered and waiting for an ack`,
      detail: once
        ? "Every message has been handed out. This consumer delivers each one only once, so unacked ones don't come back."
        : `Every message has been handed out. Unacked ones are redelivered after ${wait}, or right away if you nak them.`,
    };
  }
  if (pending === 0) {
    return {
      tone: "info",
      title: "Caught up",
      detail: "This consumer has no messages left to deliver. Publish to the stream, or browse its history in Message Browser.",
    };
  }
  return {
    tone: "info",
    title: `Got ${n(received)} of ${n(requested)}`,
    detail: `${n(pending)} still queued. Another client may be pulling from this consumer at the same time, or the 2s wait ended before more arrived.`,
  };
}
