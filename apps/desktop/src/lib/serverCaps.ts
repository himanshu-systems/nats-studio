import { useQuery } from "@tanstack/react-query";
import { ipc, type JsAccountInfoDto } from "@bindings";
import { useActiveConnection } from "./activeConnection";

/**
 * What the connected server supports, from its version (INFO) and JetStream
 * API level (`$JS.API.INFO`, ADR-44). Since 2.12 the server rejects JetStream
 * request fields it doesn't know, so features gate on this instead of trying
 * and failing.
 */

export type Feature =
  | "messageTrace"
  | "consumerPause"
  | "priorityGroups"
  | "perMessageTtl"
  | "batchDirectGet"
  | "counters"
  | "atomicBatch"
  | "msgSchedules"
  | "consumerReset";

export interface FeatureSpec {
  label: string;
  /** Lowest server version with it, "major.minor". */
  minVersion: string;
  /** For JetStream features: lowest API level, when the server reports one. */
  minApiLevel?: number;
  /** One line on what it enables in Studio. */
  hint: string;
}

export const FEATURES: Record<Feature, FeatureSpec> = {
  messageTrace: { label: "Message tracing", minVersion: "2.11", hint: "Follow a message across servers, mappings and imports." },
  consumerPause: { label: "Consumer pause", minVersion: "2.11", minApiLevel: 1, hint: "Pause and resume a consumer without deleting it." },
  priorityGroups: { label: "Priority groups", minVersion: "2.11", minApiLevel: 1, hint: "Pinned clients and overflow for pull consumers." },
  perMessageTtl: { label: "Per-message TTL", minVersion: "2.11", minApiLevel: 1, hint: "Expire individual messages with the Nats-TTL header." },
  batchDirectGet: { label: "Batch direct get", minVersion: "2.11", minApiLevel: 1, hint: "Read many messages, or by time, in one request." },
  counters: { label: "Counters", minVersion: "2.12", minApiLevel: 2, hint: "Distributed counter streams (Nats-Incr)." },
  atomicBatch: { label: "Atomic batch publish", minVersion: "2.12", minApiLevel: 2, hint: "Publish several messages all-or-nothing." },
  msgSchedules: { label: "Message schedules", minVersion: "2.12", minApiLevel: 2, hint: "Delayed and scheduled messages." },
  consumerReset: { label: "Consumer reset", minVersion: "2.14", hint: "Move a consumer back to a sequence." },
};

/** "v2.15.3", "2.12.0-RC.1" -> [2, 15, 3]; unparseable -> null. */
export function parseVersion(v: string | undefined): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(v?.trim() ?? "");
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Is `version` at least `min` ("major.minor")? Unknown version -> false. */
export function versionAtLeast(version: string | undefined, min: string): boolean {
  const v = parseVersion(version);
  const m = parseVersion(min);
  if (!v || !m) return false;
  return v[0] !== m[0] ? v[0] > m[0] : v[1] >= m[1];
}

export interface ServerCaps {
  version?: string;
  /** Undefined when JetStream info isn't available (disabled, no permission, loading). */
  apiLevel?: number;
  has: (f: Feature) => boolean;
}

/**
 * The version decides; the API level can only narrow it, and only when the
 * server reports one (0 means "older than 2.11", so a 2.11+ server reporting
 * 0 would be inconsistent and the version wins).
 */
export function serverCaps(version: string | undefined, apiLevel?: number): ServerCaps {
  const has = (f: Feature): boolean => {
    const spec = FEATURES[f];
    if (!versionAtLeast(version, spec.minVersion)) return false;
    if (spec.minApiLevel !== undefined && apiLevel !== undefined && apiLevel > 0) {
      return apiLevel >= spec.minApiLevel;
    }
    return true;
  };
  return { version, apiLevel, has };
}

export const jsAccountKey = (connId: string): [string, string] => ["js-account", connId];

/** JetStream account info for a connection; disabled when the server has no JetStream. */
export function useJsAccount(connId: string | null, enabled = true) {
  const { connections } = useActiveConnection();
  const jetstream = connections.find((c) => c.connectionId === connId)?.serverInfo?.jetstream ?? false;
  return useQuery<JsAccountInfoDto>({
    queryKey: jsAccountKey(connId ?? ""),
    queryFn: () => ipc.jetstream.accountInfo({ connectionId: connId! }),
    enabled: enabled && connId !== null && jetstream,
    staleTime: 30_000,
  });
}

/** Capabilities of the active connection's server. */
export function useServerCaps(): ServerCaps {
  const { active } = useActiveConnection();
  const account = useJsAccount(active?.connectionId ?? null);
  return serverCaps(active?.serverInfo?.version, account.data?.apiLevel);
}
