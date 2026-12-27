import { useEffect, useState, type JSX } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ipc, KvOperation } from "@bindings";
import type { KvRevisionDto, KvWatchEvent } from "@bindings";
import { Badge, Panel, SectionLabel } from "../../components/ui";
import { errorMessage } from "../messaging/message";
import { base64ToUtf8 } from "./kvShared";
import { useTimeFormat } from "../../lib/time";

/** How many changes the feed keeps. */
const MAX_CHANGES = 100;
/** Changes are collected this long, so a busy bucket costs a few redraws a second. */
const BATCH_MS = 100;

/** A change as the feed shows it, its value decoded once. */
type Change = Pick<KvRevisionDto, "key" | "revision" | "operation" | "created"> & { preview: string };

const toChange = ({ key, revision, operation, created, valueBase64 }: KvRevisionDto): Change => ({
  key,
  revision,
  operation,
  created,
  preview: operation === KvOperation.Put ? (base64ToUtf8(valueBase64) ?? "binary").slice(0, 200) : "",
});

/**
 * Changes to a bucket as they happen. Watching also refreshes the key list and
 * the open key. Mounted only while watching; unmounting stops the watch.
 */
export function KvWatchFeed({
  connId,
  bucket,
  onSelect,
}: {
  connId: string;
  bucket: string;
  onSelect: (key: string) => void;
}): JSX.Element {
  const times = useTimeFormat();
  const qc = useQueryClient();
  const [changes, setChanges] = useState<Change[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [state, setState] = useState<"starting" | "live" | "ended">("starting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let subscriptionId: string | null = null;
    // What has arrived and isn't shown yet, and which keys need reading again.
    const arrived: KvRevisionDto[] = [];
    let changed = new Set<string>();
    let allChanged = false;
    let due = false;
    let refreshing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One round of refetches at a time, so a busy bucket can't keep cancelling
    // them, and always one more after the last change, so none is missed.
    const refresh = (): void => {
      due = true;
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        while (!stopped && due) {
          due = false;
          const keys = changed;
          const all = allChanged;
          changed = new Set();
          allChanged = false;
          await qc.invalidateQueries({
            predicate: ({ queryKey: [kind, conn, name, key] }) =>
              conn === connId &&
              name === bucket &&
              (kind === "kvKeys" ||
                ((kind === "kvEntry" || kind === "kvHistory") && (all || keys.has(String(key))))),
          });
        }
        refreshing = false;
      })();
    };
    const flush = (): void => {
      clearTimeout(timer);
      timer = undefined;
      const batch = arrived.splice(0).slice(-MAX_CHANGES).reverse().map(toChange);
      if (batch.length > 0) setChanges((prev) => [...batch, ...prev].slice(0, MAX_CHANGES));
      refresh();
    };
    const schedule = (): void => {
      timer ??= setTimeout(flush, BATCH_MS);
    };
    const onEvent = (event: KvWatchEvent): void => {
      if (stopped) return;
      if (event.kind === "change") {
        arrived.push(event.data);
        if (arrived.length > MAX_CHANGES * 2) arrived.splice(0, MAX_CHANGES);
        changed.add(event.data.key);
        schedule();
      } else if (event.kind === "skipped") {
        setSkipped((n) => n + event.data);
        // Which keys those were is unknown: read whatever is open again.
        allChanged = true;
        schedule();
      } else if (event.kind === "error") {
        setError(event.data.message);
      } else {
        flush();
        setState("ended");
      }
    };
    ipc.jetstream
      .kvWatch({ connectionId: connId, bucket }, onEvent)
      .then((handle) => {
        if (stopped) return void ipc.pubsub.unsubscribe(handle.subscriptionId);
        subscriptionId = handle.subscriptionId;
        setState((s) => (s === "starting" ? "live" : s));
        // Catch anything written before the watch was in place.
        refresh();
      })
      .catch((e: unknown) => {
        if (stopped) return;
        setError(errorMessage(e));
        setState("ended");
      });
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (subscriptionId !== null) void ipc.pubsub.unsubscribe(subscriptionId);
    };
  }, [connId, bucket, qc]);

  return (
    <Panel className="flex max-h-56 shrink-0 flex-col overflow-hidden p-3">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>Live changes</SectionLabel>
        <span className="flex items-center gap-2">
          {skipped > 0 && (
            <span className="text-2xs text-warning" title="They arrived faster than the window could take them.">
              {skipped.toLocaleString()} not shown
            </span>
          )}
          <Badge tone={state === "live" ? "positive" : state === "ended" ? "danger" : "neutral"}>
            {state === "live" ? "watching" : state === "ended" ? "stopped" : "starting"}
          </Badge>
        </span>
      </div>
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      {changes.length === 0 ? (
        <p className="mt-2 text-xs text-muted">Nothing yet. Changes made from now on appear here.</p>
      ) : (
        <ul className="mt-2 min-h-0 space-y-0.5 overflow-auto">
          {changes.map((c) => (
            <li key={c.revision}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-surface-2"
                onClick={() => onSelect(c.key)}
              >
                <span className="w-[7em] shrink-0 font-mono text-faint" title={c.created}>
                  {times.clock(c.created)}
                </span>
                <Badge tone={c.operation === KvOperation.Put ? "positive" : "danger"}>{c.operation}</Badge>
                <span className="shrink-0 font-mono text-content">{c.key}</span>
                <span className="truncate font-mono text-muted">{c.preview}</span>
                <span className="ml-auto shrink-0 font-mono text-faint">rev {c.revision}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
