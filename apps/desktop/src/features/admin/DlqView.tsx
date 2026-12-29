import { useEffect, useRef, useState, type JSX } from "react";
import { ipc, PayloadEncoding, type SubStreamEvent } from "@bindings";
import { useAccess } from "../../lib/access";
import { useProduction } from "../../lib/production";
import { useConfirm } from "../../components/ConfirmDialog";
import { RequireConnection } from "../../components/RequireConnection";
import { Badge, Button, EmptyState, cx } from "../../components/ui";
import { plural } from "../../lib/words";
import { isTimeout, parsePubAck } from "../messaging/publishDraft";
import { useTimeFormat } from "../../lib/time";

const MAX_ROWS = 500;
const ACK_TIMEOUT_MS = 2000;

/** Headers that steer a publish. Sent again, a message ID gets the copy dropped
 *  as a duplicate, an expectation gets it refused, and a rollup deletes. */
const PUBLISH_CONTROLS = /^nats-(msg-id$|expected-|rollup$)/i;

// JetStream publishes poison-message advisories on these subjects. Wildcard tail
// is `<stream>.<consumer>`; we derive the kind from the subject, not a lib.
const ADVISORY_SUBJECTS = [
  "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.>",
  "$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.>",
] as const;

type Kind = "max_deliveries" | "terminated";

interface DlqRow {
  id: string;
  ts: string;
  kind: Kind;
  stream: string;
  consumer: string;
  streamSeq: number;
  deliveries: number;
}

const KIND_META: Record<Kind, { label: string; tone: "warning" | "danger" }> = {
  max_deliveries: { label: "max-deliveries", tone: "warning" },
  terminated: { label: "terminated", tone: "danger" },
};

/** atob → bytes → UTF-8 text. Advisory bodies are JSON. */
function decodeUtf8Base64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function DlqView(): JSX.Element {
  return <RequireConnection needsRead>{(connId) => <Dlq connId={connId} />}</RequireConnection>;
}

function Dlq({ connId }: { connId: string }): JSX.Element {
  const times = useTimeFormat();
  const [rows, setRows] = useState<DlqRow[]>([]);
  // It starts by itself, so it is never drawn as switched off first.
  const [listening, setListening] = useState(true);
  const { writeBlocked } = useAccess(connId);
  const confirm = useConfirm();
  const production = useProduction();
  const [error, setError] = useState<string | null>(null);
  // Per-row action state, keyed by row id: which action is in-flight, an inline
  // result notice, and which row is awaiting a purge confirm.
  const [pending, setPending] = useState<Record<string, "redeliver" | "purge">>({});
  const [notice, setNotice] = useState<Record<string, { tone: "positive" | "warning" | "danger"; text: string }>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const subsRef = useRef<string[]>([]);
  // Each time it starts listening is a numbered run. Stopping or leaving ends
  // the run, so a subscription the server confirms late is dropped, not doubled.
  const runRef = useRef(0);

  const clearFrom = <T,>(id: string) => (prev: Record<string, T>): Record<string, T> => {
    const next = { ...prev };
    delete next[id];
    return next;
  };

  // Re-inject the original stored message so its consumer redelivers it.
  const redeliver = async (row: DlqRow): Promise<void> => {
    setPending((p) => ({ ...p, [row.id]: "redeliver" }));
    setNotice(clearFrom(row.id));
    try {
      const res = await ipc.jetstream.getMessages({
        connectionId: connId,
        stream: row.stream,
        startSeq: row.streamSeq,
        limit: 1,
      });
      // startSeq is clamped up to the stream's first seq, so a purged message can
      // yield a *different* (later) one — a seq mismatch means it's really gone.
      const msg = res.messages[0];
      if (!msg || msg.seq !== row.streamSeq) {
        setNotice((n) => ({ ...n, [row.id]: { tone: "warning", text: "message no longer in stream" } }));
        return;
      }
      // A request, so the stream says whether it stored the copy.
      const reply = await ipc.pubsub.request({
        connectionId: connId,
        subject: msg.subject,
        payload: msg.payloadBase64,
        encoding: PayloadEncoding.Base64,
        headers: msg.headers.filter((h) => !PUBLISH_CONTROLS.test(h.name)),
        timeoutMs: ACK_TIMEOUT_MS,
      });
      const ack = parsePubAck(reply);
      setNotice((n) => ({
        ...n,
        [row.id]:
          ack.kind === "stored"
            ? { tone: "positive", text: `republished as #${ack.seq}` }
            : ack.kind === "refused"
              ? { tone: "danger", text: `refused: ${ack.description}` }
              : { tone: "warning", text: "sent, but the stream didn't confirm" },
      }));
    } catch (e) {
      setNotice((n) => ({
        ...n,
        [row.id]: isTimeout(e)
          ? { tone: "warning", text: "sent, but the stream didn't confirm" }
          : { tone: "danger", text: e instanceof Error ? e.message : String(e) },
      }));
    } finally {
      setPending(clearFrom(row.id));
    }
  };

  // Delete this dead letter from the stream, then drop its row.
  const purge = async (row: DlqRow): Promise<void> => {
    if (production) {
      const ok = await confirm({
        title: `Delete message #${row.streamSeq}?`,
        typeName: row.stream,
        description: `On stream "${row.stream}". This cannot be undone.`,
        confirmLabel: "Delete message",
        confirmIcon: "trash",
      });
      if (!ok) return;
    }
    setPending((p) => ({ ...p, [row.id]: "purge" }));
    setNotice(clearFrom(row.id));
    try {
      await ipc.jetstream.deleteMessage({ connectionId: connId, stream: row.stream, seq: row.streamSeq });
      setConfirmId(null);
      setRows((prev) => prev.filter((r) => r.id !== row.id));
    } catch (e) {
      setNotice((n) => ({ ...n, [row.id]: { tone: "danger", text: e instanceof Error ? e.message : String(e) } }));
      setPending(clearFrom(row.id));
    }
  };

  const onEvent = (event: SubStreamEvent): void => {
    if (event.kind === "error") {
      setError(`${event.data.code}: ${event.data.message}`);
      return;
    }
    if (event.kind !== "message") return;
    const view = event.data;
    try {
      const body = JSON.parse(decodeUtf8Base64(view.payloadBase64)) as {
        stream?: string;
        consumer?: string;
        stream_seq?: number;
        deliveries?: number;
      };
      const kind: Kind = view.subject.includes("MAX_DELIVERIES") ? "max_deliveries" : "terminated";
      const row: DlqRow = {
        id: crypto.randomUUID(),
        ts: view.ts,
        kind,
        stream: body.stream ?? "—",
        consumer: body.consumer ?? "—",
        streamSeq: body.stream_seq ?? 0,
        deliveries: body.deliveries ?? 0,
      };
      setRows((prev) => [row, ...prev].slice(0, MAX_ROWS));
    } catch {
      // Non-JSON advisory body — ignore.
    }
  };

  const endRun = (): void => {
    runRef.current += 1;
    for (const id of subsRef.current) void ipc.pubsub.unsubscribe(id);
    subsRef.current = [];
  };

  const stop = (): void => {
    endRun();
    setListening(false);
  };

  const start = async (): Promise<void> => {
    if (subsRef.current.length > 0) return;
    const run = ++runRef.current;
    setError(null);
    setListening(true);
    for (const subject of ADVISORY_SUBJECTS) {
      try {
        const handle = await ipc.pubsub.subscribe({ connectionId: connId, subject }, (event) => {
          if (run === runRef.current) onEvent(event);
        });
        if (run !== runRef.current) {
          void ipc.pubsub.unsubscribe(handle.subscriptionId);
          return;
        }
        subsRef.current.push(handle.subscriptionId);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
    // Nothing got through, so nothing is being listened to.
    if (run === runRef.current && subsRef.current.length === 0) setListening(false);
  };

  // Auto-start on mount; tear every subscription down on unmount.
  useEffect(() => {
    void start();
    return endRun;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted">
            {plural(rows.length, "dead letter")}
            {listening ? ", listening for more" : ", not listening"}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={listening ? "clock" : "alert"}
            onClick={() => (listening ? stop() : void start())}
          >
            {listening ? "Stop" : "Start"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={() => setRows([])}
            disabled={rows.length === 0}
          >
            Clear
          </Button>
        </div>
      </div>

      {error &&<p className="border-b border-border/60 px-4 py-1.5 text-xs text-danger">{error}</p>}

      <div className="min-h-0 flex-1 overflow-auto">
        {rows.length === 0 ? (
          <EmptyState title="No dead letters yet">
            A message shows up here when a consumer gives up on it: it reached MaxDeliver, or a consumer
            terminated it.
          </EmptyState>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 bg-surface text-left">
              <tr className="border-b border-border text-2xs text-muted">
                <th className="px-4 py-2 font-semibold">Time</th>
                <th className="px-4 py-2 font-semibold">Kind</th>
                <th className="px-4 py-2 font-semibold">Stream</th>
                <th className="px-4 py-2 font-semibold">Consumer</th>
                <th className="px-4 py-2 font-semibold">Seq</th>
                <th className="px-4 py-2 font-semibold">Deliveries</th>
                <th className="px-4 py-2 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const note = notice[r.id];
                const busy = pending[r.id];
                return (
                <tr
                  key={r.id}
                  className={cx("border-b border-border/60", i % 2 === 1 && "bg-surface-2/40")}
                >
                  <td className="whitespace-nowrap px-4 py-1.5 font-mono text-xs text-muted">
                    {times.clock(r.ts)}
                  </td>
                  <td className="px-4 py-1.5">
                    <Badge tone={KIND_META[r.kind].tone}>{KIND_META[r.kind].label}</Badge>
                  </td>
                  <td className="px-4 py-1.5 font-medium text-content">{r.stream}</td>
                  <td className="px-4 py-1.5 text-content">{r.consumer}</td>
                  <td className="px-4 py-1.5 font-mono text-xs text-muted">{r.streamSeq}</td>
                  <td className="px-4 py-1.5 font-mono text-xs text-muted">{r.deliveries}</td>
                  <td className="px-4 py-1.5">
                    <div className="flex items-center justify-end gap-1.5">
                      {note && (
                        <span
                          className={cx(
                            "text-2xs",
                            note.tone === "positive"
                              ? "text-positive"
                              : note.tone === "warning"
                                ? "text-warning"
                                : "text-danger",
                          )}
                        >
                          {note.text}
                        </span>
                      )}
                      {confirmId === r.id ? (
                        <>
                          <Button
                            size="sm"
                            variant="danger"
                            onClick={() => void purge(r)}
                            disabled={busy !== undefined}
                          >
                            {busy === "purge" ? "Purging…" : "Confirm purge"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmId(null)}
                            disabled={busy !== undefined}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            icon="replay"
                            onClick={() => void redeliver(r)}
                            disabled={busy !== undefined || !!writeBlocked}
                            title={writeBlocked ?? "Publishes a copy to the same subject, for every consumer that takes it"}
                          >
                            {busy === "redeliver" ? "Redelivering…" : "Redeliver"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon="trash"
                            onClick={() => setConfirmId(r.id)}
                            disabled={busy !== undefined || !!writeBlocked}
                            title={writeBlocked}
                          >
                            Purge
                          </Button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
