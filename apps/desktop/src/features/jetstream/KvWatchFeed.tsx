import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ipc, KvOperation } from "@bindings";
import type { KvRevisionDto, KvWatchEvent } from "@bindings";
import { Badge, Panel, SectionLabel } from "../../components/ui";
import { errorMessage } from "../messaging/message";
import { base64ToUtf8, entryKey, historyKey, keysKey } from "./kvShared";

/** How many changes the feed keeps. */
const MAX_CHANGES = 100;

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
  const qc = useQueryClient();
  const [changes, setChanges] = useState<KvRevisionDto[]>([]);
  const [state, setState] = useState<"starting" | "live" | "ended">("starting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let subscriptionId: string | null = null;
    // One round of refetches at a time, so a busy bucket can't keep cancelling
    // them, and always one more after the last change, so none is missed.
    const stale = new Map<string, readonly string[]>();
    let refreshing = false;
    const refresh = (...queryKeys: (readonly string[])[]): void => {
      for (const key of queryKeys) stale.set(key.join("\n"), key);
      if (refreshing) return;
      refreshing = true;
      void (async () => {
        while (!stopped && stale.size > 0) {
          const round = [...stale.values()];
          stale.clear();
          await Promise.allSettled(round.map((queryKey) => qc.invalidateQueries({ queryKey })));
        }
        refreshing = false;
      })();
    };
    const onEvent = (event: KvWatchEvent): void => {
      if (stopped) return;
      if (event.kind === "change") {
        const change = event.data;
        setChanges((prev) => [change, ...prev].slice(0, MAX_CHANGES));
        refresh(keysKey(connId, bucket), entryKey(connId, bucket, change.key), historyKey(connId, bucket, change.key));
      } else if (event.kind === "error") {
        setError(event.data.message);
      } else {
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
        refresh(keysKey(connId, bucket));
      })
      .catch((e: unknown) => {
        if (stopped) return;
        setError(errorMessage(e));
        setState("ended");
      });
    return () => {
      stopped = true;
      if (subscriptionId !== null) void ipc.pubsub.unsubscribe(subscriptionId);
    };
  }, [connId, bucket, qc]);

  return (
    <Panel className="flex max-h-56 shrink-0 flex-col overflow-hidden p-3">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>Live changes</SectionLabel>
        <Badge tone={state === "live" ? "positive" : state === "ended" ? "danger" : "neutral"}>
          {state === "live" ? "watching" : state === "ended" ? "stopped" : "starting"}
        </Badge>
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
                <span className="w-20 shrink-0 font-mono text-faint" title={c.created}>
                  {new Date(c.created).toLocaleTimeString()}
                </span>
                <Badge tone={c.operation === KvOperation.Put ? "positive" : "danger"}>{c.operation}</Badge>
                <span className="shrink-0 font-mono text-content">{c.key}</span>
                <span className="truncate font-mono text-muted">
                  {c.operation === KvOperation.Put ? (base64ToUtf8(c.valueBase64) ?? "binary") : ""}
                </span>
                <span className="ml-auto shrink-0 font-mono text-faint">rev {c.revision}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
