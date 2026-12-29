import { useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, StreamRetention } from "@bindings";
import type { MessageView, StoredMessageDto, StreamInfoDto } from "@bindings";
import { emptyPick, useListChoice } from "../../lib/useListChoice";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useJsTarget } from "../../lib/uiStore";
import { useAccess } from "../../lib/access";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Badge, Button, EmptyState, Panel, cx } from "../../components/ui";
import { Select } from "../../components/Select";
import { ErrorNote } from "../../components/ErrorNote";
import { useConfirm } from "../../components/ConfirmDialog";
import { PayloadView, exportMessages, FlashBadge, fmtBytes, useFlash } from "../messaging/message";
import { useTimeFormat } from "../../lib/time";

const PAGE = 50;

const streamsKey = (connId: string): [string, string] => ["streams", connId];
const messagesKey = (
  connId: string,
  stream: string,
  startSeq: number,
): [string, string, string, number] => ["jsMessages", connId, stream, startSeq];

/** Decode base64 to UTF-8, or `null` if the bytes aren't valid UTF-8 (binary). */
function base64ToUtf8(b64: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Adapt a stored JetStream message into the shared `MessageView` for `PayloadView`
 *  — the same JSON/Text/Hex/Protobuf/MessagePack/Base64 viewer used everywhere else. */
function toView(msg: StoredMessageDto): MessageView {
  const text = base64ToUtf8(msg.payloadBase64);
  return {
    seq: msg.seq,
    subject: msg.subject,
    headers: msg.headers,
    payloadBase64: msg.payloadBase64,
    size: msg.size,
    format: text === null ? "binary" : "text",
    compression: "none",
    preview: text ?? msg.payloadBase64,
    ts: msg.timeRfc3339,
  };
}

export function MessageBrowserView(): JSX.Element {
  return <RequireConnection needsRead>{(connId) => <Browser connId={connId} />}</RequireConnection>;
}

function Browser({ connId }: { connId: string }): JSX.Element {
  const times = useTimeFormat();
  const inFront = useInFront();
  const streams = useQuery({
    queryKey: streamsKey(connId),
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
    enabled: inFront,
  });
  const streamNames = (streams.data?.streams ?? []).map((s) => s.config.name);

  const streamChoice = useListChoice(streamNames, streams.dataUpdatedAt, () => resetTo(1), "stream");
  const stream = streamChoice.chosen;

  const streamInfo = streams.data?.streams.find((s) => s.config.name === stream);
  const [startSeq, setStartSeq] = useState(1);
  const [selected, setSelected] = useState<number | null>(null);
  const [downloaded, flash] = useFlash();

  const page = useQuery({
    queryKey: messagesKey(connId, stream ?? "", startSeq),
    queryFn: () =>
      ipc.jetstream.getMessages({
        connectionId: connId,
        stream: stream ?? "",
        startSeq,
        limit: PAGE,
      }),
    enabled: stream !== null,
  });

  const messages = page.data?.messages ?? [];
  const firstSeq = page.data?.firstSeq ?? 0;
  const lastSeq = page.data?.lastSeq ?? 0;
  const lastOnPage = messages.at(-1)?.seq ?? startSeq;

  const canPrev = stream !== null && startSeq > firstSeq && !page.isFetching;
  const canNext =
    stream !== null && messages.length > 0 && lastOnPage < lastSeq && !page.isFetching;

  const resetTo = (seq: number): void => {
    setStartSeq(seq);
    setSelected(null);
  };
  // "Browse messages" from the Streams view.
  useJsTarget("browser", (t) => {
    streamChoice.pick(t.stream);
    resetTo(1);
  });

  const selectedMsg = messages.find((m) => m.seq === selected) ?? null;
  // "No messages" only once a page has come back.
  let rangeLabel = "";
  if (messages.length > 0) rangeLabel = `seq ${messages[0]?.seq}–${lastOnPage}`;
  else if (page.data) rangeLabel = "No messages in range";
  else if (!streams.isError && !page.isError) rangeLabel = "Loading…";
  const isRefreshing = streams.isFetching || page.isFetching;
  const refetchAll = (): void => {
    void streams.refetch();
    if (stream !== null) void page.refetch();
  };

  return (
    <div className="grid h-full grid-rows-[auto_1fr] gap-4 overflow-hidden p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="max-w-[14em]"
          recentKind="stream"
          value={stream ?? ""}
          onChange={(v) => {
            streamChoice.pick(v);
            resetTo(1);
          }}
          options={streamNames.map((n) => ({ value: n, label: n }))}
          disabled={streamNames.length === 0}
          placeholder={emptyPick(streams, "No streams")}
        />
        {stream && lastSeq > 0 && (
          <span className="text-xs text-muted">
            Stored: #{firstSeq} to #{lastSeq}
          </span>
        )}
        {streamChoice.gone !== null && (
          <span role="status" className="text-xs text-warning">
            Stream “{streamChoice.gone}” no longer exists.
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            icon="replay"
            iconClassName={isRefreshing ? "animate-spin" : undefined}
            onClick={refetchAll}
            disabled={isRefreshing}
          >
            Refresh
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="inbox"
            onClick={() => flash(`Downloaded ${exportMessages(messages.map(toView), stream ?? "messages", "json")}`)}
            disabled={messages.length === 0}
          >
            Export JSON
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="inbox"
            onClick={() => flash(`Downloaded ${exportMessages(messages.map(toView), stream ?? "messages", "csv")}`)}
            disabled={messages.length === 0}
          >
            Export CSV
          </Button>
          <FlashBadge message={downloaded} />
        </div>
      </div>

      {streams.isError && <ErrorNote error={streams.error} />}

      {streams.data && stream === null ? (
        <EmptyState title="No streams">
          This account has no JetStream streams to browse.
        </EmptyState>
      ) : (
        <SplitPane id="browser" className="min-h-0 gap-4" initial={70} min={40} max={85} stackBelow={1024}>
          <Panel className="flex min-h-0 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 p-2">
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => resetTo(Math.max(firstSeq, startSeq - PAGE))}
                  disabled={!canPrev}
                >
                  Prev
                </Button>
                <JumpToSeq disabled={stream === null} onJump={resetTo} />
              </div>
              <span className="text-2xs tabular-nums text-muted">
                {rangeLabel}
              </span>
              <Button
                size="sm"
                variant="outline"
                icon="chevron-right"
                onClick={() => resetTo(lastOnPage + 1)}
                disabled={!canNext}
              >
                Next
              </Button>
            </div>

            {page.isError && <ErrorNote className="m-2" error={page.error} />}

            {page.data && messages.length === 0 ? (
              <p className="p-3 text-xs text-muted">{emptyReason(streamInfo, startSeq, lastSeq)}</p>
            ) : (
              <ul className="min-h-0 divide-y divide-border/50 overflow-auto">
                {messages.map((m) => (
                  <li key={m.seq}>
                    <button
                      type="button"
                      onClick={() => setSelected(m.seq)}
                      className={cx(
                        "flex w-full items-center gap-3 px-3 py-2 text-left text-xs",
                        m.seq === selected ? "bg-accent/10" : "hover:bg-surface-2",
                      )}
                    >
                      <span className="w-[5.5em] shrink-0 tabular-nums text-muted">#{m.seq}</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-content">
                        {m.subject}
                      </span>
                      <span className="shrink-0 tabular-nums text-faint">{fmtBytes(m.size)}</span>
                      <span className="hidden shrink-0 text-faint sm:inline">
                        {times.clock(m.timeRfc3339)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <div className="min-h-0 overflow-auto">
            {selectedMsg ? (
              <MessageDetail
                connId={connId}
                stream={stream!}
                msg={selectedMsg}
                onDeleted={() => setSelected(null)}
              />
            ) : (
              <Panel className="p-4">
                <p className="text-xs text-muted">Select a message to view its payload.</p>
              </Panel>
            )}
          </div>
        </SplitPane>
      )}
    </div>
  );
}

/** Why a page is empty, in terms of the stream's retention. */
export function emptyReason(info: StreamInfoDto | undefined, startSeq: number, lastSeq: number): string {
  if (info && (info.state.messages ?? 0) === 0) {
    if (info.config.retention === StreamRetention.WorkQueue) {
      return "This work-queue stream is empty: a message is removed as soon as a consumer acks it. Publish more, or browse while consumers are stopped.";
    }
    if (info.config.retention === StreamRetention.Interest) {
      return "This interest stream is empty: messages are removed once every consumer has acked them, and are not kept at all while it has no consumers.";
    }
    return "This stream has no messages yet.";
  }
  if (startSeq > lastSeq) return `Nothing after #${lastSeq.toLocaleString()} yet.`;
  return "No messages in this range: they were deleted, purged or expired.";
}

/** Jump straight to a sequence instead of paging 50-at-a-time — e.g. "seq 233"
 *  to start reading from a known point in the stream's history. */
function JumpToSeq({ disabled, onJump }: { disabled: boolean; onJump: (seq: number) => void }): JSX.Element {
  const [value, setValue] = useState("");

  const go = (): void => {
    const n = Math.floor(Number(value));
    if (Number.isFinite(n) && n > 0) onJump(n);
  };

  return (
    <div className="flex items-center gap-1">
      <input
        className="field h-8 w-20 text-xs tabular-nums"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") go();
        }}
        placeholder="seq #"
        inputMode="numeric"
        disabled={disabled}
        aria-label="Jump to sequence"
      />
      <Button type="button" size="sm" variant="outline" onClick={go} disabled={disabled || value.trim() === ""}>
        Go
      </Button>
    </div>
  );
}

function MessageDetail({
  connId,
  stream,
  msg,
  onDeleted,
}: {
  connId: string;
  stream: string;
  msg: StoredMessageDto;
  onDeleted: () => void;
}): JSX.Element {
  const times = useTimeFormat();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { writeBlocked } = useAccess(connId);

  const remove = useMutation({
    mutationFn: () =>
      ipc.jetstream.deleteMessage({ connectionId: connId, stream, seq: msg.seq }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jsMessages", connId, stream] });
      onDeleted();
    },
  });

  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="neutral">#{msg.seq}</Badge>
          <span className="truncate font-mono text-sm text-content">{msg.subject}</span>
        </div>
        <Button
          size="sm"
          variant="danger"
          icon="trash"
          className="shrink-0"
          disabled={!!writeBlocked}
          title={writeBlocked}
          onClick={() => {
            void confirm({
              title: `Delete message #${msg.seq}?`,
              typeName: stream,
              description: `On stream "${stream}". This cannot be undone.`,
              consequences: [
                `The message on subject "${msg.subject}" will be permanently removed from the stream.`,
                "It can't be recovered, not even by pull consumers that haven't read it yet.",
              ],
              confirmLabel: "Delete message",
              confirmIcon: "trash",
            }).then((ok) => {
              if (ok) remove.mutate();
            });
          }}
        >
          Delete
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted">
        <span className="tabular-nums">{fmtBytes(msg.size)}</span>
        <span>{times.dateTime(msg.timeRfc3339)}</span>
      </div>

      <PayloadView view={toView(msg)} />

      {remove.isError && <ErrorNote error={remove.error} />}
    </Panel>
  );
}
