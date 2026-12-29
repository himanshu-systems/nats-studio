import { useEffect, useRef, useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, NatsStudioError, PayloadEncoding, StreamRetention } from "@bindings";
import type { FetchedMessageDto, MessageView } from "@bindings";
import { emptyPick, useListChoice } from "../../lib/useListChoice";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useJsTarget, useUiStore } from "../../lib/uiStore";
import { useAccess } from "../../lib/access";
import { RequireConnection } from "../../components/RequireConnection";
import { Badge, Button, EmptyState, Panel, cx } from "../../components/ui";
import { Subject } from "../../components/Subject";
import { NumberInput } from "../../components/NumberInput";
import { Select } from "../../components/Select";
import { ErrorNote } from "../../components/ErrorNote";
import { plural } from "../../lib/words";
import { useProduction } from "../../lib/production";
import { useConfirm } from "../../components/ConfirmDialog";
import { PayloadView, PUBLISH_CONFIRM_MS } from "../messaging/message";
import { explainFetch, fetchNote, fetchTakesMessages } from "./jsModel";
import { UsageBar } from "./jsUi";

const streamsKey = (connId: string): [string, string] => ["streams", connId];
const consumersKey = (connId: string, stream: string): [string, string, string] => [
  "consumers",
  connId,
  stream,
];

/** The three interactive ack outcomes → the tiny body published to `ackSubject`. */
const ACK_BODY = { ack: "+ACK", nak: "-NAK", term: "+TERM" } as const;
type AckAction = keyof typeof ACK_BODY;

const TAKES_READ_ONLY =
  "This connection is read-only, and this consumer won't deliver a message twice, so fetching would take it for good.";
const LAST_TRY = "This was its last delivery attempt, so a nak can't bring it back.";

/** Decode base64 to UTF-8, or `null` if the bytes aren't valid UTF-8 (binary). */
function base64ToUtf8(b64: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Adapt a fetched JetStream message into the shared `MessageView` for `PayloadView`. */
function toView(msg: FetchedMessageDto): MessageView {
  const text = base64ToUtf8(msg.payloadBase64);
  return {
    seq: msg.streamSeq,
    subject: msg.subject,
    headers: msg.headers,
    payloadBase64: msg.payloadBase64,
    size: msg.size,
    format: text === null ? "binary" : "text",
    compression: "none",
    preview: text ?? msg.payloadBase64,
    ts: new Date().toISOString(),
  };
}

export function ConsumerLabView(): JSX.Element {
  return <RequireConnection needsRead>{(connId) => <ConsumerLab connId={connId} />}</RequireConnection>;
}

function ConsumerLab({ connId }: { connId: string }): JSX.Element {
  const qc = useQueryClient();
  const openLiveTail = useUiStore((s) => s.openLiveTail);
  const inFront = useInFront();
  const streams = useQuery({
    queryKey: streamsKey(connId),
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
    enabled: inFront,
  });
  const streamNames = (streams.data?.streams ?? []).map((s) => s.config.name);
  const { writeBlocked } = useAccess(connId);

  const streamChoice = useListChoice(
    streamNames,
    streams.dataUpdatedAt,
    () => {
      consumerChoice.pick(null);
      clearResults();
    },
    "stream",
  );
  const stream = streamChoice.chosen;

  const consumers = useQuery({
    queryKey: consumersKey(connId, stream ?? ""),
    queryFn: () => ipc.jetstream.listConsumers({ connectionId: connId, streamName: stream ?? "" }),
    enabled: inFront && stream !== null,
    refetchInterval: LIST_REFETCH_MS,
  });
  const consumerList = consumers.data?.consumers ?? [];
  const consumerNames = consumerList.map((c) => c.name);

  const consumerChoice = useListChoice(consumerNames, consumers.dataUpdatedAt, () => clearResults(), "consumer");
  const consumer = consumerChoice.chosen;
  const consumerInfo = consumerList.find((c) => c.name === consumer) ?? null;
  const isPushConsumer = consumerInfo !== null && !consumerInfo.isPull;
  const takes = consumerInfo !== null && fetchTakesMessages(consumerInfo);
  const fetchBlocked = takes && writeBlocked ? TAKES_READ_ONLY : undefined;
  const outOfTries = (m: FetchedMessageDto): boolean => !!consumerInfo?.maxDeliver && m.numDelivered >= consumerInfo.maxDeliver;
  const isRefreshing = streams.isFetching || consumers.isFetching;
  const refetchAll = (): void => {
    void streams.refetch();
    if (stream) void consumers.refetch();
  };
  const refreshConsumers = (): void => {
    void qc.invalidateQueries({ queryKey: consumersKey(connId, stream ?? "") });
  };

  const [batch, setBatch] = useState(10);
  const [messages, setMessages] = useState<FetchedMessageDto[]>([]);
  const [acted, setActed] = useState<Record<number, AckAction>>({});
  const [actErrors, setActErrors] = useState<Record<number, unknown>>({});
  const [actingSeq, setActingSeq] = useState<number | null>(null);
  const [lastFetch, setLastFetch] = useState<{ requested: number; received: number; stoppedReason?: string } | null>(null);
  const [selected, setSelected] = useState(0);

  const clearResults = (): void => {
    setLastFetch(null);
    setMessages([]);
    setActed({});
    setActErrors({});
    setSelected(0);
  };
  const pickStream = (v: string | null): void => {
    streamChoice.pick(v);
    consumerChoice.pick(null);
    clearResults();
  };
  const pickConsumer = (v: string | null): void => {
    consumerChoice.pick(v);
    clearResults();
  };
  // "Open in Consumer Lab" from the Consumers view.
  useJsTarget("consumerlab", (t) => {
    pickStream(t.stream);
    if (t.consumer) consumerChoice.pick(t.consumer);
  });

  const fetch = useMutation({
    mutationFn: () =>
      ipc.jetstream.fetchMessages({
        connectionId: connId,
        stream: stream ?? "",
        consumer: consumer ?? "",
        batch,
      }),
    onSuccess: (resp) => {
      setMessages(resp.messages);
      setSelected(0);
      setActed({});
      setActErrors({});
      setLastFetch({ requested: batch, received: resp.messages.length, stoppedReason: resp.stoppedReason });
      refreshConsumers();
    },
    onError: (err) => {
      // Stream/consumer vanished underneath us (deleted elsewhere) — refresh
      // the pickers instead of leaving the user stuck on a dead selection.
      if (err instanceof NatsStudioError && (err.code === "STREAM_NOT_FOUND" || err.code === "CONSUMER_NOT_FOUND")) {
        void qc.invalidateQueries({ queryKey: streamsKey(connId) });
        refreshConsumers();
      }
    },
  });

  const publish = useMutation({
    mutationFn: (vars: { subject: string; payload: string }) =>
      ipc.pubsub.publish({
        connectionId: connId,
        subject: vars.subject,
        payload: vars.payload,
        encoding: PayloadEncoding.Utf8,
        headers: [],
        confirmMs: PUBLISH_CONFIRM_MS,
      }),
  });

  // Where the stream keeps messages only until they are acknowledged, an ack deletes.
  const confirm = useConfirm();
  const production = useProduction();
  const retention = streams.data?.streams.find((s) => s.config.name === stream)?.config.retention;
  const mayAck = async (count: number): Promise<boolean> => {
    if (!production || !stream || retention === StreamRetention.Limits) return true;
    return confirm({
      title: `Acknowledge ${plural(count, "message")}?`,
      description: "On this stream an acknowledged message can be deleted for good.",
      typeName: stream,
      confirmLabel: "Acknowledge",
      confirmIcon: "check",
    });
  };

  const act = async (msg: FetchedMessageDto, action: AckAction): Promise<void> => {
    if (!msg.ackSubject) return;
    if (action === "ack" && !(await mayAck(1))) return;
    setActingSeq(msg.streamSeq);
    setActErrors((e) => {
      if (!(msg.streamSeq in e)) return e;
      const next = { ...e };
      delete next[msg.streamSeq];
      return next;
    });
    publish.mutate(
      { subject: msg.ackSubject, payload: ACK_BODY[action] },
      {
        onSuccess: () => {
          const at = messages.indexOf(msg);
          // Under ack policy "all", an ack also settles everything delivered before it.
          const settled = action === "ack" && consumerInfo?.ackPolicy === "all" ? messages.slice(0, at + 1) : [msg];
          setActed((a) => ({
            ...a,
            ...Object.fromEntries(settled.filter((m) => m === msg || a[m.streamSeq] !== "term").map((m) => [m.streamSeq, action])),
          }));
          // Move on to the next message still waiting for a decision.
          if (at === selected) {
            const next = messages.findIndex(
              (m, i) => i > at && m.ackSubject && acted[m.streamSeq] === undefined,
            );
            if (next >= 0) setSelected(next);
          }
          refreshConsumers();
        },
        onError: (err) => {
          setActErrors((e) => ({ ...e, [msg.streamSeq]: err }));
        },
        onSettled: () => {
          setActingSeq(null);
        },
      },
    );
  };

  // Ack every fetched message not yet acted on, one after another.
  const unacted = messages.filter((m) => m.ackSubject && acted[m.streamSeq] === undefined);
  const [ackingAll, setAckingAll] = useState(false);
  const ackAll = async (): Promise<void> => {
    if (!(await mayAck(unacted.length))) return;
    setAckingAll(true);
    try {
      for (const m of unacted) {
        try {
          await ipc.pubsub.publish({
            connectionId: connId,
            subject: m.ackSubject,
            payload: ACK_BODY.ack,
            encoding: PayloadEncoding.Utf8,
            headers: [],
          });
          setActed((a) => ({ ...a, [m.streamSeq]: "ack" }));
        } catch (err) {
          setActErrors((e) => ({ ...e, [m.streamSeq]: err }));
        }
      }
    } finally {
      setAckingAll(false);
      refreshConsumers();
    }
  };

  const explanation =
    lastFetch && consumerInfo ? explainFetch(consumerInfo, lastFetch.requested, lastFetch.received, lastFetch.stoppedReason) : null;

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-4 [&>*]:shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="max-w-[12.5em]"
          recentKind="stream"
          value={stream ?? ""}
          onChange={pickStream}
          options={streamNames.map((n) => ({ value: n, label: n }))}
          disabled={streamNames.length === 0}
          placeholder={emptyPick(streams, "No streams")}
        />
        <Select
          className="max-w-[15em]"
          recentKind="consumer"
          value={consumer ?? ""}
          onChange={pickConsumer}
          options={consumerList.map((c) => ({
            value: c.name,
            label: c.name,
            hint: c.isPull ? `pull, ${(c.numPending ?? 0).toLocaleString()} queued` : "push, watch in Live Tail",
          }))}
          disabled={consumerList.length === 0}
          placeholder={emptyPick(stream === null ? streams : consumers, "No consumers")}
        />
        {(streamChoice.gone ?? consumerChoice.gone) !== null && (
          <p role="status" className="text-xs text-warning">
            {streamChoice.gone !== null ? `Stream “${streamChoice.gone}”` : `Consumer “${consumerChoice.gone}”`} no longer
            exists.
          </p>
        )}
        <Button
          size="sm"
          variant="outline"
          icon="replay"
          iconClassName={isRefreshing ? "animate-spin" : undefined}
          onClick={refetchAll}
          disabled={isRefreshing}
          className="ml-auto"
        >
          Refresh
        </Button>
      </div>

      {streams.isError && <ErrorNote error={streams.error} />}
      {consumers.isError && <ErrorNote error={consumers.error} />}

      {consumerInfo && (
        <section className="space-y-3 border-b border-border pb-3">
          <p className="text-xs text-muted">
            <span className="mr-2 font-mono text-sm font-semibold text-content">{consumerInfo.name}</span>
            {consumerInfo.isPull ? "Pull" : "Push"} consumer. Delivers {consumerInfo.deliverPolicy}, ack{" "}
            {consumerInfo.ackPolicy},{" "}
            {consumerInfo.filterSubject ? (
              <span className="font-mono">
                filter <Subject value={consumerInfo.filterSubject} />
              </span>
            ) : (
              "all subjects"
            )}
          </p>
          <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4">
            <LabStat label="Queued" value={consumerInfo.numPending} hint="In the stream, not yet delivered to this consumer." />
            <div title="Delivered, not yet acked. Delivery pauses when this reaches max ack pending.">
              <UsageBar
                label="Awaiting ack"
                used={consumerInfo.numAckPending ?? 0}
                limit={consumerInfo.maxAckPending}
                fmt={(n) => n.toLocaleString()}
              />
            </div>
            <LabStat label="Redelivered" value={consumerInfo.numRedelivered} warn hint="Delivered more than once: nak'd, or not acked within the ack wait." />
            <LabStat
              label="Ack wait / max deliver"
              text={`${consumerInfo.ackWaitSeconds ? `${consumerInfo.ackWaitSeconds}s` : "default"} / ${consumerInfo.maxDeliver ? consumerInfo.maxDeliver.toLocaleString() : "∞"}`}
              hint="How long a delivered message may stay unacked before redelivery, and how many attempts it gets."
            />
          </div>
          <p className="text-2xs text-faint">
            Acked up to #{(consumerInfo.ackFloorStreamSeq ?? 0).toLocaleString()}, last delivered #
            {(consumerInfo.deliveredStreamSeq ?? 0).toLocaleString()}
          </p>
        </section>
      )}

      {consumerInfo && !isPushConsumer && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted">
            Batch
            <NumberInput
              min={1}
              max={100}
              className="field h-8 w-16 text-xs"
              value={batch}
              parse={(raw) => Math.min(100, Math.max(1, Math.floor(Number(raw)) || 1))}
              onValue={setBatch}
              aria-label="Batch size"
            />
          </label>
          <Button
            size="sm"
            icon="beaker"
            onClick={() => fetch.mutate()}
            disabled={consumer === null || fetch.isPending || !!fetchBlocked}
            title={fetchBlocked}
          >
            {fetch.isPending ? "Fetching…" : "Fetch"}
          </Button>
          {unacted.length > 0 && (
            <Button size="sm" variant="outline" icon="check" onClick={() => void ackAll()} disabled={ackingAll || !!writeBlocked} title={writeBlocked}>
              {ackingAll ? "Acking…" : `Ack all (${unacted.length})`}
            </Button>
          )}
          <span className={cx("text-2xs", takes ? "text-warning" : "text-faint")}>{fetchNote(consumerInfo)}</span>
        </div>
      )}

      {fetch.isError && <ErrorNote error={fetch.error} />}
      {explanation && (
        <div
          role="status"
          className={cx(
            "rounded-lg border px-3 py-2 text-xs",
            explanation.tone === "warn" ? "border-warning/30 bg-warning/10" : "border-accent/25 bg-accent/10",
          )}
        >
          <p className="font-medium text-content">{explanation.title}</p>
          <p className="mt-0.5 text-muted">{explanation.detail}</p>
        </div>
      )}

      {messages.length === 0 ? (
        isPushConsumer ? (
          <EmptyState
            flush
            title="Push consumer: the server delivers to a subject"
            action={
              consumerInfo?.deliverSubject ? (
                <Button icon="signal" onClick={() => openLiveTail(consumerInfo.deliverSubject!, consumerInfo.deliverGroup)}>
                  Watch “{consumerInfo.deliverSubject}” in Live Tail
                </Button>
              ) : undefined
            }
          >
            There is nothing to fetch: the server pushes this consumer's messages to its deliver subject as
            they arrive, so you read them by subscribing there.
            {consumerInfo?.deliverGroup ? (
              <>
                {" "}It delivers only to the queue group <span className="font-mono">“{consumerInfo.deliverGroup}”</span>,
                so Live Tail subscribes with that group and takes a share of its messages.
              </>
            ) : (
              " If nothing else is subscribed, you receive them in its worker's place."
            )}
            {consumerInfo?.ackPolicy === "none" && " It asks for no acks, so what you receive isn't sent again."}
          </EmptyState>
        ) : lastFetch === null ? (
          <EmptyState flush title={consumer ? "Fetch a batch to inspect messages" : "Pick a consumer"}>
            {!consumer
              ? "Choose a stream and one of its consumers above."
              : takes
                ? `Fetch takes messages from this consumer: it won't deliver them again, so its workers don't get what you fetch.${fetchBlocked ? " This connection is read-only, so Fetch is off." : ""}`
                : "Fetch pulls messages from this consumer without acking them, so you can read each one and decide: ack, nak (redeliver) or term (give up)."}
          </EmptyState>
        ) : null
      ) : (
        <div className="grid min-h-[440px] flex-1 !shrink gap-3 lg:grid-cols-[minmax(240px,320px)_minmax(0,1fr)]">
          <MessageList
            messages={messages}
            acted={acted}
            errors={actErrors}
            selected={selected}
            onSelect={setSelected}
            onAct={(m, action) => {
              if (action === "nak" && outOfTries(m)) return;
              if (!writeBlocked && !acted[m.streamSeq] && m.ackSubject && !ackingAll && actingSeq === null) void act(m, action);
            }}
          />
          {stream && messages[selected] && (
            <MessageDetail
              key={`${messages[selected]!.streamSeq}-${selected}`}
              writeBlocked={writeBlocked}
              stream={stream}
              lastTry={outOfTries(messages[selected]!)}
              workQueue={streams.data?.streams.find((s) => s.config.name === stream)?.config.retention === StreamRetention.WorkQueue}
              msg={messages[selected]!}
              acted={acted[messages[selected]!.streamSeq]}
              acting={actingSeq === messages[selected]!.streamSeq || ackingAll}
              error={actErrors[messages[selected]!.streamSeq]}
              onAct={(m, a) => void act(m, a)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function LabStat(props: { label: string; value?: number; text?: string; warn?: boolean; hint: string }): JSX.Element {
  const v = props.value;
  return (
    <div title={props.hint}>
      <div className="text-xs text-muted">{props.label}</div>
      <div
        className={cx(
          "font-mono text-base font-semibold tabular-nums",
          props.warn && (v ?? 0) > 0 ? "text-warning" : "text-content",
        )}
      >
        {props.text ?? (v ?? 0).toLocaleString()}
      </div>
    </div>
  );
}

const ACTED_LABEL: Record<AckAction, string> = { ack: "Acked", nak: "Nak’d", term: "Termed" };
const ACTED_TONE: Record<AckAction, "positive" | "warning" | "danger"> = {
  ack: "positive",
  nak: "warning",
  term: "danger",
};

/** Compact, keyboard-navigable list of the fetched batch. */
function MessageList({
  messages,
  acted,
  errors,
  selected,
  onSelect,
  onAct,
}: {
  messages: FetchedMessageDto[];
  acted: Record<number, AckAction>;
  errors: Record<number, unknown>;
  selected: number;
  onSelect: (i: number) => void;
  onAct: (msg: FetchedMessageDto, action: AckAction) => void;
}): JSX.Element {
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const decided = messages.filter((m) => acted[m.streamSeq] !== undefined).length;

  const onKey = (e: React.KeyboardEvent): void => {
    const cur = messages[selected];
    if (e.key === "ArrowDown" || e.key === "j") onSelect(Math.min(messages.length - 1, selected + 1));
    else if (e.key === "ArrowUp" || e.key === "k") onSelect(Math.max(0, selected - 1));
    else if ((e.key === "a" || e.key === "n") && cur) onAct(cur, e.key === "a" ? "ack" : "nak");
    else return;
    e.preventDefault();
  };

  return (
    <Panel className="flex min-h-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 text-2xs text-muted">
        <span>
          {messages.length} fetched, {decided} decided
        </span>
        <span className="text-faint" title="Keyboard: ↑/↓ to move, A to ack, N to nak">
          Keys: ↑ ↓ to move, A ack, N nak
        </span>
      </div>
      <ul
        ref={listRef}
        role="listbox"
        aria-label="Fetched messages"
        tabIndex={0}
        onKeyDown={onKey}
        className="min-h-0 flex-1 overflow-auto outline-none"
      >
        {messages.map((m, i) => {
          const state = acted[m.streamSeq];
          const failed = errors[m.streamSeq] !== undefined;
          const preview = toView(m).preview;
          return (
            <li
              key={`${m.streamSeq}-${i}`}
              role="option"
              aria-selected={i === selected}
              data-index={i}
              onClick={() => onSelect(i)}
              className={cx(
                "cursor-pointer border-b border-l-2 border-b-border/60 px-3 py-1.5",
                i === selected ? "border-l-accent bg-accent/10" : "border-l-transparent hover:bg-surface-2",
                state && "opacity-55",
              )}
            >
              <div className="flex items-center gap-2 text-xs">
                <span className="shrink-0 font-mono tabular-nums text-muted">#{m.streamSeq > 0 ? m.streamSeq : "—"}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-content">{m.subject}</span>
                {m.numDelivered > 1 && (
                  <span className="shrink-0 font-mono text-2xs text-warning" title={`Delivered ${m.numDelivered} times`}>
                    ×{m.numDelivered}
                  </span>
                )}
                {failed ? (
                  <span className="shrink-0 text-2xs font-medium text-danger">failed</span>
                ) : state ? (
                  <Badge tone={ACTED_TONE[state]}>{ACTED_LABEL[state]}</Badge>
                ) : null}
              </div>
              <div className="truncate font-mono text-2xs text-faint">{preview || "(empty payload)"}</div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** The selected message: decision buttons on top, payload and headers below. */
function MessageDetail({
  msg,
  acted,
  acting,
  writeBlocked,
  workQueue,
  stream,
  lastTry,
  error,
  onAct,
}: {
  workQueue?: boolean;
  stream: string;
  lastTry?: boolean;
  msg: FetchedMessageDto;
  acted: AckAction | undefined;
  acting?: boolean;
  writeBlocked?: string;
  error: unknown;
  onAct: (msg: FetchedMessageDto, action: AckAction) => void;
}): JSX.Element {
  const confirm = useConfirm();
  const view = toView(msg);
  return (
    <Panel className="flex min-h-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="neutral">{msg.streamSeq > 0 ? `#${msg.streamSeq}` : "#—"}</Badge>
          <span className="truncate font-mono text-sm font-medium text-content">
            <Subject value={msg.subject} />
          </span>
          <Badge tone={msg.numDelivered > 1 ? "warning" : "neutral"}>delivered ×{msg.numDelivered}</Badge>
          <span className="shrink-0 text-xs tabular-nums text-faint">{msg.size.toLocaleString()} B</span>
        </div>
        {acted ? (
          <Badge tone={ACTED_TONE[acted]}>{ACTED_LABEL[acted]}</Badge>
        ) : !msg.ackSubject ? (
          <Badge tone="neutral">Ack not required</Badge>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" icon="check" onClick={() => onAct(msg, "ack")} disabled={acting || !!writeBlocked} title={writeBlocked}>
              Ack
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon="alert"
              onClick={() => onAct(msg, "nak")}
              disabled={acting || !!writeBlocked || lastTry}
              title={writeBlocked ?? (lastTry ? LAST_TRY : undefined)}
            >
              Nak
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon="x"
              disabled={acting || !!writeBlocked}
              title={writeBlocked}
              onClick={() => {
                void confirm({
                  title: `Terminate message #${msg.streamSeq}?`,
                  typeName: stream,
                  description: `On subject "${msg.subject}".`,
                  consequences: [
                    // Acks are per consumer: only a work queue loses the message.
                    workQueue
                      ? "This is a work-queue stream, so the message is deleted from it."
                      : "This consumer won't be given it again. Other consumers of the stream are not affected.",
                    msg.numDelivered > 1 ? `It was already delivered ${msg.numDelivered} times.` : "",
                  ].filter(Boolean),
                  confirmLabel: "Terminate",
                  confirmIcon: "x",
                }).then((ok) => {
                  if (ok) onAct(msg, "term");
                });
              }}
            >
              Term
            </Button>
          </div>
        )}
      </div>
      {error !== undefined && (
        <div className="px-4 pt-3">
          <ErrorNote error={error} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        <PayloadView view={view} />
      </div>
    </Panel>
  );
}
