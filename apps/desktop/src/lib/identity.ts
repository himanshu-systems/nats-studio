import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { ipc, type SessionIdentityDto } from "@bindings";

export const identityKey = (connectionId: string): readonly string[] => ["connection", "identity", connectionId];

/**
 * Who the server says a connection is, and what it may do (ADR-0023 §2.1).
 * Asked once per connection; `useLiveEvents` refreshes it when the
 * connection (re)connects, since a config reload can change permissions.
 */
export function useIdentity(connectionId: string | undefined, connected: boolean): UseQueryResult<SessionIdentityDto> {
  return useQuery({
    queryKey: identityKey(connectionId ?? "none"),
    queryFn: () => ipc.connection.identity(connectionId ?? ""),
    enabled: Boolean(connectionId) && connected,
    staleTime: Infinity,
  });
}

/** The capability checks the backend runs, in the UI's words. */
export const CHECK_LABELS: Record<string, string> = {
  "streams.list": "See streams",
  "messages.read": "Read stored messages",
  "consumers.create": "Create consumers",
  "streams.create": "Create streams",
  "streams.delete": "Delete streams",
  replies: "Get replies to requests",
};

/** An NKey user is its 56-character public key, starting with U. */
export function isNkeyUser(user: string): boolean {
  return /^U[A-Z2-7]{55}$/.test(user);
}

/** A user as shown: an NKey public key is cut to its start and end. */
export function shortUser(user: string): string {
  return isNkeyUser(user) ? `${user.slice(0, 6)}…${user.slice(-4)}` : user;
}

export interface SubjectGroups {
  /** Application subjects. */
  app: string[];
  /** JetStream API subjects, without the `$JS.API.` prefix. */
  jetstreamApi: string[];
  /** Everything else that starts with `$` or `_`: acks, inboxes, system. */
  other: string[];
}

/** Sort permission patterns into what a developer reads them as. */
export function groupSubjects(patterns: string[]): SubjectGroups {
  const groups: SubjectGroups = { app: [], jetstreamApi: [], other: [] };
  for (const p of patterns) {
    if (p.startsWith("$JS.API.")) groups.jetstreamApi.push(p.slice("$JS.API.".length));
    else if (p.startsWith("$") || p.startsWith("_")) groups.other.push(p);
    else groups.app.push(p);
  }
  return groups;
}

/** "3 h", "2 days": how long until credentials expire. */
export function fmtExpiry(secs: number): string {
  if (secs < 90) return `${secs} s`;
  if (secs < 90 * 60) return `${Math.round(secs / 60)} min`;
  if (secs < 36 * 3600) return `${Math.round(secs / 3600)} h`;
  return `${Math.round(secs / 86400)} days`;
}
