import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, NatsStudioError, PayloadEncoding } from "@bindings";
import type { FetchedMessageDto, MessageView } from "@bindings";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useJsTarget, useUiStore } from "../../lib/uiStore";
import { RequireConnection } from "../../components/RequireConnection";
import { Badge, Button, EmptyState, Panel, SectionLabel, cx } from "../../components/ui";
import { Select } from "../../components/Select";
import { ErrorNote } from "../../components/ErrorNote";
import { useConfirm } from "../../components/ConfirmDialog";
import { Icon } from "../../components/Icon";
import { PayloadView } from "../messaging/message";
import { explainFetch } from "./jsModel";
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
  return <RequireConnection>{(connId) => <ConsumerLab connId={connId} />}</RequireConnection>;
}

function ConsumerLab({ connId }: { connId: string }): JSX.Element {
  const qc = useQueryClient();
  const openLiveTail = useUiStore((s) => s.openLiveTail);
  const streams = useQuery({
    queryKey: streamsKey(connId),
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
  });
  const streamNames = (streams.data?.streams ?? []).map((s) => s.config.name);

  const [pickedStream, setPickedStream] = useState<string | null>(null);
  const stream = pickedStream ?? streamNames[0] ?? null;

  const consumers = useQuery({
    queryKey: consumersKey(connId, stream ?? ""),
    queryFn: () => ipc.jetstream.listConsumers({ connectionId: connId, streamName: stream ?? "" }),
    enabled: stream !== null,
    refetchInterval: LIST_REFETCH_MS,
  });
  const consumerList = consumers.data?.consumers ?? [];
  const consumerNames = consumerList.map((c) => c.name);

  const [pickedConsumer, setPickedConsumer] = useState<string | null>(null);
  const consumer = pickedConsumer ?? consumerNames[0] ?? null;
  const consumerInfo = consumerList.find((c) => c.name === consumer) ?? null;
  const isPushConsumer = consumerInfo !== null && !consumerInfo.isPull;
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

  const pickStream = (v: string | null): void => {
    setPickedStream(v);
    setPickedConsumer(null);
    setLastFetch(null);
    setMessages([]);
    setActed({});
    setActErrors({});
  };
  const pickConsumer = (v: string | null): void => {
    setPickedConsumer(v);
    setLastFetch(null);
    setMessages([]);
    setActed({});
    setActErrors({});
  };
  // "Open in Consumer Lab" from the Consumers view.
  useJsTarget("consumerlab", (t) => {
    pickStream(t.stream);
    if (t.consumer) setPickedConsumer(t.consumer);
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
      }),
  });

  const act = (msg: FetchedMessageDto, action: AckAction): void => {
    if (!msg.ackSubject) return;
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
          setActed((a) => ({ ...a, [msg.streamSeq]: action }));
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
    <div className="h-full space-y-3 overflow-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <SectionLabel>Consumer Lab</SectionLabel>
        <Select
          className="max-w-[200px]"
          value={stream ?? ""}
          onChange={pickStream}
          options={streamNames.map((n) => ({ value: n, label: n }))}
          disabled={streamNames.length === 0}
          placeholder="No streams"
        />
        <Select
          className="max-w-[240px]"
          value={consumer ?? ""}
          onChange={pickConsumer}
          options={consumerList.map((c) => ({
            value: c.name,
            label: c.name,
            hint: c.isPull ? `pull · ${(c.numPending ?? 0).toLocaleString()} queued` : "push · watch in Live Tail",
          }))}
          disabled={consumerList.length === 0}
          placeholder="No consumers"
        />
        <Button
          size="sm"
          variant="outline"
          icon="replay"
          iconClassName={isRefreshing ? "animate-spin" : undefined}
          onClick={refetchAll}
          disabled={isRefreshing}
          className="ml-auto"
        >
          {isRefreshing ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {streams.isError && <ErrorNote error={streams.error} />}
      {consumers.isError && <ErrorNote error={consumers.error} />}

      {consumerInfo && (
        <Panel className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold text-content">{consumerInfo.name}</span>
            <Badge tone={consumerInfo.isPull ? "neutral" : "accent"}>{consumerInfo.isPull ? "Pull" : "Push"}</Badge>
            <Badge tone="neutral">deliver {consumerInfo.deliverPolicy}</Badge>
            <Badge tone="neutral">ack {consumerInfo.ackPolicy}</Badge>
            <span className="font-mono text-xs text-muted">
              {consumerInfo.filterSubject ? `filter ${consumerInfo.filterSubject}` : "all subjects"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <LabStat label="Queued" value={consumerInfo.numPending} hint="In the stream, not yet delivered to this consumer." />
            <div className="rounded-lg border border-border px-3 py-2" title="Delivered, not yet acked. Delivery pauses when this reaches max ack pending.">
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
          <p className="text-[11px] text-faint">
            Acked up to #{(consumerInfo.ackFloorStreamSeq ?? 0).toLocaleString()} · last delivered #
            {(consumerInfo.deliveredStreamSeq ?? 0).toLocaleString()}
          </p>
        </Panel>
      )}

      {consumerInfo && !isPushConsumer && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted">
            Batch
            <input
              type="number"
              min={1}
              max={100}
              className="field h-8 w-16 text-xs"
              value={batch}
              onChange={(e) => setBatch(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
              aria-label="Batch size"
            />
          </label>
          <Button size="sm" icon="beaker" onClick={() => fetch.mutate()} disabled={consumer === null || fetch.isPending}>
            {fetch.isPending ? "Fetching…" : "Fetch"}
          </Button>
          {unacted.length > 0 && (
            <Button size="sm" variant="outline" icon="check" onClick={() => void ackAll()} disabled={ackingAll}>
              {ackingAll ? "Acking…" : `Ack all (${unacted.length})`}
            </Button>
          )}
          <span className="text-[11px] text-faint">
            Fetched messages stay unacked until you act on them; unacked ones come back after the ack wait.
          </span>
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
            icon="signal"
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
            {consumerInfo?.deliverGroup && (
              <>
                {" "}It delivers only to the queue group <span className="font-mono">“{consumerInfo.deliverGroup}”</span>,
                so Live Tail subscribes with that group.
              </>
            )}
          </EmptyState>
        ) : lastFetch === null ? (
          <EmptyState icon="beaker" title={consumer ? "Fetch a batch to inspect messages" : "Pick a consumer"}>
            {consumer
              ? "Fetch pulls messages from this consumer without acking them, so you can read each one and decide: ack, nak (redeliver) or term (give up)."
              : "Choose a stream and one of its consumers above."}
          </EmptyState>
        ) : null
      ) : (
        <ul className="space-y-2.5">
          {messages.map((m, i) => (
            <MessageRow
              key={`${m.streamSeq}-${i}`}
              msg={m}
              acted={acted[m.streamSeq]}
              acting={actingSeq === m.streamSeq || ackingAll}
              error={actErrors[m.streamSeq]}
              onAct={act}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function LabStat(props: { label: string; value?: number; text?: string; warn?: boolean; hint: string }): JSX.Element {
  const v = props.value;
  return (
    <div className="rounded-lg border border-border px-3 py-2" title={props.hint}>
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

function MessageRow({
  msg,
  acted,
  acting,
  error,
  onAct,
}: {
  msg: FetchedMessageDto;
  acted: AckAction | undefined;
  acting?: boolean;
  error: unknown;
  onAct: (msg: FetchedMessageDto, action: AckAction) => void;
}): JSX.Element {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const view = toView(msg);
  return (
    <Panel className={acted ? "space-y-3 p-4 opacity-60" : "space-y-3 p-4"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Badge tone="neutral">{msg.streamSeq > 0 ? `#${msg.streamSeq}` : "#—"}</Badge>
          <Badge tone={msg.numDelivered > 1 ? "warning" : "neutral"}>
            delivered ×{msg.numDelivered}
          </Badge>
          <span className="truncate font-mono text-sm text-content">{msg.subject}</span>
          <span className="shrink-0 tabular-nums text-faint">{msg.size} B</span>
        </div>
        {acted ? (
          <Badge tone={ACTED_TONE[acted]}>{ACTED_LABEL[acted]}</Badge>
        ) : !msg.ackSubject ? (
          <Badge tone="neutral">Ack not required</Badge>
        ) : (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" icon="check" onClick={() => onAct(msg, "ack")} disabled={acting}>
              Ack
            </Button>
            <Button size="sm" variant="outline" icon="alert" onClick={() => onAct(msg, "nak")} disabled={acting}>
              Nak
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon="x"
              disabled={acting}
              onClick={() => {
                void confirm({
                  title: `Terminate message #${msg.streamSeq}?`,
                  description: `On subject "${msg.subject}".`,
                  consequences: [
                    "It's marked permanently failed and won't be redelivered to this or any other consumer.",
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
      {error !== undefined && <ErrorNote error={error} />}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1.5 rounded-md text-left text-xs text-muted transition-colors hover:text-content"
      >
        <Icon
          name="chevron-down"
          size={12}
          className={cx("shrink-0 transition-transform", open && "rotate-180")}
        />
        {open ? <span>Hide payload</span> : <span className="truncate font-mono">{view.preview || "(empty payload)"}</span>}
      </button>
      {open && <PayloadView view={view} />}
    </Panel>
  );
}
