import { useEffect, useRef, useState, type JSX } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, StreamRetention } from "@bindings";
import type { ConsumerConfigDto, ConsumerInfoDto, StreamInfoDto } from "@bindings";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useJsTarget, useUiStore } from "../../lib/uiStore";
import { useAccess } from "../../lib/access";
import { subjectsOverlap } from "../../lib/subjectMatch";
import { useServerCaps } from "../../lib/serverCaps";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Button, EmptyState, IconButton, SearchInput, cx } from "../../components/ui";
import { Subjects } from "../../components/Subject";
import { plural } from "../../lib/words";
import { Select } from "../../components/Select";
import { useConfirm } from "../../components/ConfirmDialog";
import { SubjectInput } from "../../components/SubjectInput";
import { rememberSubject } from "../../lib/subjectSuggest";
import { errorMessage } from "../messaging/message";
import { fmtCount, parseCount, parseDuration } from "./jsFormat";
import {
  cliRecipe,
  consumerApiConfig,
  consumerConfigApi,
  consumerEditDiff,
  consumerFilters,
  consumerHealth,
  consumerToConfig,
  type HealthLevel,
} from "./jsModel";
import {
  ChangePreview,
  CodeBlock,
  CopyButton,
  DetailSection,
  Drawer,
  Field,
  HealthDot,
  KV,
  LOCKED_HINT,
  moveSelection,
  SortHeader,
  sortRows,
  Tabs,
  type Sort,
} from "./jsUi";

const streamsKey = (connId: string): [string, string] => ["streams", connId];
const consumersKey = (connId: string, stream: string): [string, string, string] => ["consumers", connId, stream];

interface Row {
  key: string;
  stream: string;
  info: ConsumerInfoDto;
  health: ReturnType<typeof consumerHealth>;
}

const ALL = "__all__";
const HEALTH_RANK: Record<HealthLevel, number> = { warn: 0, info: 1, ok: 2 };
type Col = "health" | "name" | "stream" | "filter" | "pending" | "ackPending" | "redelivered" | "waiting";
const TABS = ["Overview", "Config", "JSON", "CLI"] as const;
type Tab = (typeof TABS)[number];

export function ConsumersView(): JSX.Element {
  return <RequireConnection>{(connId) => <Consumers connId={connId} />}</RequireConnection>;
}

function Consumers({ connId }: { connId: string }): JSX.Element {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { writeBlocked } = useAccess(connId);
  const inFront = useInFront();
  const streams = useQuery({
    queryKey: streamsKey(connId),
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
    enabled: inFront,
  });
  const streamList = streams.data?.streams ?? [];
  const streamNames = streamList.map((s) => s.config.name);

  // JetStream only lists consumers per stream (there is no "all consumers"
  // API), so fan out one query per stream and merge them into one table.
  const consumerQueries = useQueries({
    queries: streamNames.map((name) => ({
      queryKey: consumersKey(connId, name),
      queryFn: () => ipc.jetstream.listConsumers({ connectionId: connId, streamName: name }),
      refetchInterval: LIST_REFETCH_MS,
      enabled: inFront,
    })),
  });
  const allRows: Row[] = streamNames.flatMap((stream, i) =>
    (consumerQueries[i]?.data?.consumers ?? []).map((info) => ({
      key: `${stream}::${info.name}`,
      stream,
      info,
      health: consumerHealth(info),
    })),
  );
  // Until every list has answered, or failed, nothing is known to be missing.
  const loading = (!streams.data && !streams.isError) || consumerQueries.some((q) => !q.data && !q.isError);
  const fetching = streams.isFetching || consumerQueries.some((q) => q.isFetching);
  const firstError = streams.error ?? consumerQueries.find((q) => q.isError)?.error;
  const refetchAll = (): void => {
    void streams.refetch();
    consumerQueries.forEach((q) => void q.refetch());
  };

  const remove = useMutation({
    mutationFn: ({ stream, name }: { stream: string; name: string }) =>
      ipc.jetstream.deleteConsumer({ connectionId: connId, streamName: stream, name }),
    onSettled: (_d, _e, vars) => {
      void qc.invalidateQueries({ queryKey: consumersKey(connId, vars.stream) });
      void qc.invalidateQueries({ queryKey: streamsKey(connId) });
    },
  });
  const askDelete = (stream: string, info: ConsumerInfoDto): void => {
    void confirm({
      title: `Delete consumer "${info.name}"?`,
      typeName: info.name,
      description: `On stream "${stream}". This cannot be undone.`,
      consequences: [
        (info.numPending ?? 0) > 0
          ? `${plural(info.numPending ?? 0, "pending message")} will stop being delivered to it.`
          : "Any messages published after this will never reach it.",
        "Anything relying on its delivery/ack progress will lose that state.",
      ],
      confirmLabel: "Delete consumer",
      confirmIcon: "x",
    }).then((ok) => {
      if (ok) remove.mutate({ stream, name: info.name });
    });
  };

  const [q, setQ] = useState("");
  const [streamFilter, setStreamFilter] = useState(ALL);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [sort, setSort] = useState<Sort<Col>>({ key: "health", dir: "asc" });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  useJsTarget("consumers", (t) => {
    setStreamFilter(t.stream);
    setSelected(t.consumer ? `${t.stream}::${t.consumer}` : null);
  });

  const needle = q.trim().toLowerCase();
  const filtered = allRows.filter(
    (r) =>
      (streamFilter === ALL || r.stream === streamFilter) &&
      (!onlyIssues || r.health.level === "warn") &&
      (needle === "" ||
        r.info.name.toLowerCase().includes(needle) ||
        r.stream.toLowerCase().includes(needle) ||
        consumerFilters(r.info).join(" ").toLowerCase().includes(needle) ||
        (r.info.deliverSubject ?? "").toLowerCase().includes(needle)),
  );
  const rows = sortRows(filtered, sort, (r, key) => {
    switch (key) {
      case "health":
        return HEALTH_RANK[r.health.level] * 1e12 - (r.info.numPending ?? 0);
      case "name":
        return r.info.name;
      case "stream":
        return r.stream;
      case "filter":
        return consumerFilters(r.info).join(", ");
      case "pending":
        return r.info.numPending ?? 0;
      case "ackPending":
        return r.info.numAckPending ?? 0;
      case "redelivered":
        return r.info.numRedelivered ?? 0;
      case "waiting":
        return r.info.numWaiting ?? 0;
    }
  });
  const current = rows.find((r) => r.key === selected) ?? rows[0] ?? null;
  const issues = allRows.filter((r) => r.health.level === "warn").length;
  const streamOf = (name: string): StreamInfoDto | undefined => streamList.find((s) => s.config.name === name);
  const streamOptions = streamList.map((s) => ({ name: s.config.name, retention: s.config.retention, subjects: s.config.subjects }));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2.5">
        <div className="w-full max-w-xs">
          <SearchInput value={q} onChange={setQ} placeholder="Filter by name, stream, subject…" />
        </div>
        <Select
          className="w-[11em]"
          value={streamFilter}
          onChange={setStreamFilter}
          options={[{ value: ALL, label: "All streams" }, ...streamNames.map((n) => ({ value: n, label: n }))]}
        />
        <button
          type="button"
          onClick={() => setOnlyIssues((v) => !v)}
          aria-pressed={onlyIssues}
          className={cx(
            "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
            onlyIssues ? "border-warning/40 bg-warning/10 text-warning" : "border-border text-muted hover:text-content",
          )}
        >
          <HealthDot level="warn" />
          Needs attention{loading || firstError ? "" : ` (${issues})`}
        </button>
        {allRows.length > 0 && (
          <span className="text-xs text-muted">
            {filtered.length === allRows.length
              ? plural(allRows.length, "consumer")
              : `${filtered.length} of ${plural(allRows.length, "consumer")}`}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <IconButton
            icon="replay"
            label="Refresh"
            className={fetching ? "[&_svg]:animate-spin" : undefined}
            onClick={refetchAll}
            disabled={fetching}
          />
          <Button size="sm" icon="plus" onClick={() => setCreating(true)} disabled={streamNames.length === 0 || !!writeBlocked} title={writeBlocked}>
            New consumer
          </Button>
        </div>
      </div>

      {(firstError || remove.isError) && (
        <p className="border-b border-border px-4 py-2 text-xs text-danger">{errorMessage(firstError ?? remove.error)}</p>
      )}

      {streams.data && streamNames.length === 0 ? (
        <EmptyState title="No streams">
          Consumers read from a stream. Create a stream first.
        </EmptyState>
      ) : allRows.length === 0 && !loading && !firstError ? (
        <EmptyState
          title="No consumers"
          action={
            <Button icon="plus" onClick={() => setCreating(true)} disabled={!!writeBlocked} title={writeBlocked}>
              New consumer
            </Button>
          }
        >
          A consumer tracks a reader's position in a stream and what it has acknowledged.
        </EmptyState>
      ) : (
        <SplitPane id="consumers-table" className="min-h-0 flex-1" initial={58} min={32} max={78} stackBelow={1024}>
          <div
            className="h-full min-h-0 overflow-auto outline-none"
            tabIndex={0}
            onKeyDown={(e) => {
              const next = moveSelection(rows.map((r) => r.key), current?.key ?? null, e.key);
              if (next !== (current?.key ?? null)) {
                e.preventDefault();
                setSelected(next);
              }
            }}
          >
            {rows.length === 0 ? (
              (loading || allRows.length > 0) && (
                <p className="px-4 py-8 text-center text-xs text-muted">
                  {loading ? "Loading consumers…" : "No consumers match the current filters."}
                </p>
              )
            ) : (
              <table className="w-full min-w-[700px] text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-border bg-surface">
                  <tr>
                    <SortHeader label="" col="health" sort={sort} onSort={setSort} className="w-6 pl-4" />
                    <SortHeader label="Name" col="name" sort={sort} onSort={setSort} />
                    <SortHeader label="Stream" col="stream" sort={sort} onSort={setSort} />
                    <SortHeader label="Filter" col="filter" sort={sort} onSort={setSort} />
                    <SortHeader label="Pending" col="pending" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Ack pend." col="ackPending" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Redeliv." col="redelivered" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Waiting" col="waiting" sort={sort} onSort={setSort} align="right" className="pr-4" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const active = current?.key === r.key;
                    return (
                      <tr
                        key={r.key}
                        onClick={() => setSelected(r.key)}
                        aria-selected={active}
                        className={cx(
                          "cursor-pointer border-b border-border/50 transition-colors",
                          active ? "bg-accent/10" : "hover:bg-surface-2/60",
                        )}
                      >
                        <td className="py-2 pl-4 pr-1">
                          <HealthDot level={r.health.level} title={`${r.health.label}: ${r.health.reason}`} />
                        </td>
                        <td className={cx("px-2 py-2 font-mono font-medium", active ? "text-accent" : "text-content")}>
                          {r.info.name}
                          <span className="ml-1.5 font-sans text-2xs font-normal text-faint">
                            {r.info.isPull ? "pull" : "push"}
                            {!r.info.durableName && ", ephemeral"}
                            {r.info.paused && <span className="text-warning">, paused</span>}
                          </span>
                        </td>
                        <td className="px-2 py-2 font-mono text-muted">{r.stream}</td>
                        <td className="max-w-[180px] px-2 py-2 font-mono text-muted">
                          <span className="block truncate">
                            {consumerFilters(r.info).length > 0 ? (
                              <Subjects values={consumerFilters(r.info)} />
                            ) : (
                              <span className="text-faint">all</span>
                            )}
                          </span>
                        </td>
                        <Num v={r.info.numPending} />
                        <Num v={r.info.numAckPending} />
                        <Num v={r.info.numRedelivered} warn />
                        <Num v={r.info.isPull ? r.info.numWaiting : undefined} className="pr-4" />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {current ? (
            <ConsumerDetail
              connId={connId}
              writeBlocked={writeBlocked}
              key={current.key}
              row={current}
              streamInfo={streamOf(current.stream)}
              onEdit={() => setEditing(current)}
              onDelete={() => askDelete(current.stream, current.info)}
            />
          ) : (
            <div />
          )}
        </SplitPane>
      )}

      <Drawer title="New consumer" open={creating} onClose={() => setCreating(false)}>
        <ConsumerForm
          connId={connId}
          initialStream={streamFilter !== ALL ? streamFilter : current?.stream}
          streams={streamOptions}
          onSaved={(stream, name) => {
            setCreating(false);
            setSelected(`${stream}::${name}`);
          }}
        />
      </Drawer>

      <Drawer title={`Edit consumer ${editing?.info.name ?? ""}`} open={editing !== null} onClose={() => setEditing(null)}>
        {editing && (
          <ConsumerForm
            key={editing.key}
            connId={connId}
            initialStream={editing.stream}
            streams={streamOptions}
            editing={editing.info}
            onSaved={() => setEditing(null)}
          />
        )}
      </Drawer>
    </div>
  );
}

function Num({ v, warn, className }: { v?: number; warn?: boolean; className?: string }): JSX.Element {
  return (
    <td
      className={cx(
        "whitespace-nowrap px-2 py-2 text-right font-mono tabular-nums",
        v === undefined || v === 0 ? "text-faint" : warn ? "text-warning" : "text-content",
        className,
      )}
      title={v?.toLocaleString()}
    >
      {v === undefined ? "—" : fmtCount(v)}
    </td>
  );
}

const HEALTH_BANNER: Record<HealthLevel, string> = {
  ok: "border-positive/25 bg-positive/10",
  info: "border-accent/25 bg-accent/10",
  warn: "border-warning/30 bg-warning/10",
};

const PAUSE_CHOICES = [
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "14400", label: "4 hours" },
  { value: "86400", label: "24 hours" },
];

/** Stop a consumer's delivery for a while, or resume it (NATS 2.11+). */
function PauseControls(props: { connId: string; stream: string; info: ConsumerInfoDto; writeBlocked?: string }): JSX.Element {
  const { connId, stream, info } = props;
  const qc = useQueryClient();
  const confirm = useConfirm();
  const caps = useServerCaps();
  const [seconds, setSeconds] = useState("900");
  const blocked =
    props.writeBlocked ?? (caps.has("consumerPause") ? undefined : "Pausing a consumer needs NATS server 2.11 or later.");

  const change = useMutation({
    mutationFn: (pauseFor: number | null) => {
      const req = { connectionId: connId, streamName: stream, name: info.name };
      return pauseFor === null
        ? ipc.jetstream.resumeConsumer(req)
        : ipc.jetstream.pauseConsumer({ ...req, seconds: pauseFor });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: consumersKey(connId, stream) }),
  });

  const askPause = (): void => {
    const label = PAUSE_CHOICES.find((c) => c.value === seconds)?.label ?? `${seconds}s`;
    void confirm({
      title: `Pause consumer "${info.name}"?`,
      description: `On stream "${stream}", for ${label}.`,
      consequences: [
        "Nothing is delivered to it until the pause ends or you resume it.",
        "Messages keep being stored, and it carries on from the same position.",
      ],
      confirmLabel: "Pause consumer",
      confirmIcon: "pause",
      danger: false,
    }).then((ok) => {
      if (ok) change.mutate(Number(seconds));
    });
  };

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {info.paused ? (
          <Button size="sm" icon="play" onClick={() => change.mutate(null)} disabled={!!blocked || change.isPending} title={blocked}>
            Resume delivery
          </Button>
        ) : (
          <>
            <span className="text-2xs text-muted">Pause for</span>
            <Select className="w-[8.5em]" value={seconds} onChange={setSeconds} options={PAUSE_CHOICES} disabled={!!blocked} />
            <Button size="sm" variant="outline" icon="pause" onClick={askPause} disabled={!!blocked || change.isPending} title={blocked}>
              Pause
            </Button>
          </>
        )}
      </div>
      {change.isError && <p className="text-xs text-danger">{errorMessage(change.error)}</p>}
    </div>
  );
}

function ConsumerDetail(props: {
  connId: string;
  row: Row;
  streamInfo?: StreamInfoDto;
  writeBlocked?: string;
  onEdit: () => void;
  onDelete: () => void;
}): JSX.Element {
  const { info, stream, health } = props.row;
  const openJetStream = useUiStore((s) => s.openJetStream);
  const openLiveTail = useUiStore((s) => s.openLiveTail);
  const [tab, setTab] = useState<Tab>("Overview");
  const exp = consumerApiConfig(info);
  const lastSeq = props.streamInfo?.state.lastSeq ?? 0;
  const firstSeq = props.streamInfo?.state.firstSeq ?? 0;
  const span = Math.max(1, lastSeq - firstSeq + 1);
  const pct = (seq: number): number => Math.min(100, Math.max(0, ((seq - firstSeq + 1) / span) * 100));

  return (
    <div className="flex h-full min-h-0 flex-col border-l border-border bg-surface">
      <div className="space-y-2.5 px-4 pb-3 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <h2 className="truncate font-mono text-base font-semibold text-content">{info.name}</h2>
              <CopyButton text={info.name} label="Copy consumer name" />
            </div>
            <p className="text-xs text-muted">
              <span className={info.durableName ? undefined : "text-warning"}>{info.durableName ? "Durable" : "Ephemeral"}</span>{" "}
              {info.isPull ? "pull" : "push"} consumer on <span className="font-mono">{stream}</span>
            </p>
          </div>
        </div>

        <div className={cx("flex items-start gap-2 rounded-lg border px-3 py-2 text-xs", HEALTH_BANNER[health.level])}>
          <HealthDot level={health.level} />
          <p className="-mt-0.5 text-content">
            <span className="font-medium">{health.label}.</span> {health.reason}
          </p>
        </div>

        <PauseControls connId={props.connId} stream={stream} info={info} writeBlocked={props.writeBlocked} />

        <div className="flex flex-wrap gap-1.5">
          {info.isPull ? (
            <Button size="sm" variant="outline" icon="beaker" onClick={() => openJetStream({ view: "consumerlab", stream, consumer: info.name })}>
              Open in Consumer Lab
            </Button>
          ) : (
            info.deliverSubject && (
              <Button size="sm" variant="outline" icon="signal" onClick={() => openLiveTail(info.deliverSubject!, info.deliverGroup)}>
                Watch in Live Tail
              </Button>
            )
          )}
          <Button size="sm" variant="outline" icon="database" onClick={() => openJetStream({ view: "streams", stream })}>
            View stream
          </Button>
          <div className="ml-auto flex gap-1.5">
            {info.durableName && (
              <Button size="sm" variant="outline" icon="pencil" onClick={props.onEdit} disabled={!!props.writeBlocked} title={props.writeBlocked}>
                Edit
              </Button>
            )}
            <Button size="sm" variant="danger" icon="x" onClick={props.onDelete} disabled={!!props.writeBlocked} title={props.writeBlocked}>
              Delete
            </Button>
          </div>
        </div>
      </div>

      <Tabs tabs={TABS} value={tab} onChange={setTab} />

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {tab === "Overview" && (
          <>
            <DetailSection title="Counters">
              <KV
                rows={[
                  ["Pending", count(info.numPending), "In the stream, not yet delivered to this consumer."],
                  ["Ack pending", count(info.numAckPending), "Delivered, waiting for an ack."],
                  [
                    "Redelivered",
                    <span className={(info.numRedelivered ?? 0) > 0 ? "text-warning" : undefined}>{count(info.numRedelivered)}</span>,
                    "Delivered more than once (nak or ack timeout).",
                  ],
                  [
                    "Waiting pulls",
                    count(info.isPull ? info.numWaiting : undefined),
                    "Open pull requests from clients. 0 with a backlog means nobody is fetching.",
                  ],
                ]}
              />
            </DetailSection>
            <DetailSection title="Position in stream">
              {props.streamInfo ? (
                <div className="space-y-2">
                  <div className="relative h-2 rounded-full bg-surface-2">
                    <div className="absolute inset-y-0 left-0 rounded-full bg-positive/60" style={{ width: `${pct(info.ackFloorStreamSeq ?? 0)}%` }} />
                    <div
                      className="absolute inset-y-0 rounded-full bg-accent/60"
                      style={{ left: `${pct(info.ackFloorStreamSeq ?? 0)}%`, width: `${Math.max(0, pct(info.deliveredStreamSeq ?? 0) - pct(info.ackFloorStreamSeq ?? 0))}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-muted">
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-positive/60" />acked</span>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-accent/60" />delivered, unacked</span>
                    <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-surface-2 ring-1 ring-border" />not delivered</span>
                  </div>
                  <KV
                    rows={[
                      ["Ack floor", `#${(info.ackFloorStreamSeq ?? 0).toLocaleString()}`, "Every message up to here is acknowledged."],
                      ["Last delivered", `#${(info.deliveredStreamSeq ?? 0).toLocaleString()}`],
                      ["Stream range", `#${firstSeq.toLocaleString()} → #${lastSeq.toLocaleString()}`],
                    ]}
                  />
                </div>
              ) : (
                <p className="text-xs text-faint">Stream info unavailable.</p>
              )}
            </DetailSection>
          </>
        )}

        {tab === "Config" && (
          <KV
            rows={[
              ["Stream", stream],
              ["Durable name", info.durableName ?? "None (ephemeral)"],
              ["Type", info.isPull ? "pull" : "push"],
              [
                "Filter subject",
                consumerFilters(info).length > 0 ? <Subjects values={consumerFilters(info)} /> : "All subjects",
              ],
              ["Deliver policy", info.deliverPolicy],
              ...(info.optStartSeq !== undefined ? [["Start sequence", `#${info.optStartSeq.toLocaleString()}`] as [string, string]] : []),
              ...(info.optStartTime ? [["Start time", info.optStartTime] as [string, string]] : []),
              ["Ack policy", info.ackPolicy],
              ["Ack wait", info.ackWaitSeconds ? `${info.ackWaitSeconds}s` : "server default"],
              ["Max deliver", info.maxDeliver ? info.maxDeliver.toLocaleString() : "unlimited"],
              ["Max ack pending", info.maxAckPending ? info.maxAckPending.toLocaleString() : "unlimited"],
              ["Deliver subject", info.deliverSubject ?? "—"],
              ...(info.deliverGroup ? [["Queue group", info.deliverGroup] as [string, string]] : []),
            ]}
          />
        )}

        {tab === "JSON" && (
          <>
            <CodeBlock
              code={JSON.stringify(exp.config, null, 2)}
              note={exp.caveat ?? "Config in JetStream API format, from what the server's consumer listing reports."}
            />
            <CodeBlock
              code={JSON.stringify(
                {
                  num_pending: info.numPending,
                  num_ack_pending: info.numAckPending,
                  num_redelivered: info.numRedelivered,
                  num_waiting: info.numWaiting,
                  ack_floor_stream_seq: info.ackFloorStreamSeq,
                  delivered_stream_seq: info.deliveredStreamSeq,
                },
                null,
                2,
              )}
              note="State snapshot."
            />
          </>
        )}

        {tab === "CLI" && (
          <CodeBlock
            code={cliRecipe("consumer", `${info.name}.json`, exp.config, stream)}
            note={exp.caveat ?? "Recreates this consumer with the nats CLI."}
          />
        )}
      </div>
    </div>
  );
}

/** A counter from the server, or a dash where it doesn't apply. */
const count = (v: number | undefined): string => (v === undefined ? "—" : v.toLocaleString());

/**
 * Create a durable consumer, or edit one when `editing` is set. Editing locks
 * what the server never lets change (stream, name, pull/push, deliver policy
 * and start point, ack policy) and shows the changes before saving.
 */
function ConsumerForm({
  connId,
  streams,
  initialStream,
  editing,
  onSaved,
}: {
  connId: string;
  streams: { name: string; retention: StreamRetention; subjects: string[] }[];
  initialStream?: string;
  editing?: ConsumerInfoDto;
  onSaved: (stream: string, name: string) => void;
}): JSX.Element {
  const init = editing ? consumerToConfig(editing) : undefined;
  const isEdit = init !== undefined;
  // A new consumer starts at its name: put the cursor there when the form opens.
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isEdit) nameRef.current?.focus();
  }, [isEdit]);
  const qc = useQueryClient();
  const streamNames = streams.map((s) => s.name);
  // Settled when the form opens, so a newer listing can't move it under the user.
  const [pickedStream, setPickedStream] = useState<string | null>(() =>
    initialStream && streamNames.includes(initialStream) ? initialStream : (streamNames[0] ?? null),
  );
  const stream = pickedStream ?? streamNames[0] ?? null;
  const streamSubjects = streams.find((s) => s.name === stream)?.subjects ?? [];
  // Work Queue streams enforce "exactly one consumer per message": the server
  // rejects any ack policy but explicit, and rejects overlapping consumers.
  // Force explicit ack here so that specific rejection can't happen — the
  // "only one consumer / non-overlapping filters" rule still comes from the
  // server, since it depends on what else already exists on the stream.
  const isWorkQueue = streams.find((s) => s.name === stream)?.retention === StreamRetention.WorkQueue;

  const [consumerType, setConsumerType] = useState<"pull" | "push">(editing && !editing.isPull ? "push" : "pull");
  const [durableName, setDurableName] = useState(init?.durableName ?? "");
  const [filterSubject, setFilterSubject] = useState(init?.filterSubject ?? "");
  // A consumer whose filters are a list keeps them: this one field can't edit it.
  const filterList = editing && !editing.filterSubject ? consumerFilters(editing) : [];
  const [ackPolicy, setAckPolicy] = useState(init?.ackPolicy ?? "explicit");
  const [deliverPolicy, setDeliverPolicy] = useState(init?.deliverPolicy ?? "all");
  const [startSeq, setStartSeq] = useState(init?.optStartSeq !== undefined ? String(init.optStartSeq) : "");
  const [startTime, setStartTime] = useState("");
  const [deliverSubject, setDeliverSubject] = useState(init?.deliverSubject ?? "");
  const [deliverGroup, setDeliverGroup] = useState(init?.deliverGroup ?? "");
  const [maxDeliver, setMaxDeliver] = useState(init?.maxDeliver ? String(init.maxDeliver) : "");
  const [ackWait, setAckWait] = useState(init?.ackWaitSeconds ? `${init.ackWaitSeconds}s` : "");
  const [maxAckPending, setMaxAckPending] = useState(init?.maxAckPending ? String(init.maxAckPending) : "");
  // When editing, the immutable settings always go back exactly as the server reported them.
  const effectiveAckPolicy = init ? init.ackPolicy : isWorkQueue ? "explicit" : ackPolicy;

  // Doesn't overlap anything the stream carries -> the consumer creates fine
  // but will never receive a message. Flag it, don't block it (the filter
  // might target subjects the stream just hasn't seen yet).
  const filterTrimmed = filterSubject.trim();
  const filterMismatch =
    filterTrimmed !== "" && streamSubjects.length > 0 && !streamSubjects.some((s) => subjectsOverlap(s, filterTrimmed));

  // Unlike the filter mismatch above, this one IS always wrong, not just
  // maybe: a push consumer delivering back into a subject its own stream
  // captures is a delivery loop, and the server unconditionally rejects it
  // ("consumer deliver subject forms a cycle") — verified live against a real
  // server, not just read off the docs. Block submit instead of warning.
  const deliverSubjectTrimmed = deliverSubject.trim();
  const deliverSubjectCycle =
    consumerType === "push" &&
    deliverSubjectTrimmed !== "" &&
    streamSubjects.some((s) => subjectsOverlap(s, deliverSubjectTrimmed));

  const nMaxDeliver = parseCount(maxDeliver);
  const nAckWaitMs = parseDuration(ackWait);
  const nStartSeq = parseCount(startSeq);
  const nMaxAckPending = parseCount(maxAckPending);

  const save = useMutation({
    mutationFn: (config: ConsumerConfigDto) => {
      const req = { connectionId: connId, streamName: stream ?? "", config };
      return isEdit ? ipc.jetstream.updateConsumer(req) : ipc.jetstream.createConsumer(req);
    },
    onSuccess: (_d, config) => {
      if (config.filterSubject) rememberSubject(config.filterSubject);
      void qc.invalidateQueries({ queryKey: consumersKey(connId, stream ?? "") });
      void qc.invalidateQueries({ queryKey: streamsKey(connId) });
      onSaved(stream ?? "", config.durableName);
    },
  });

  const config: ConsumerConfigDto = {
    durableName: durableName.trim(),
    filterSubject: filterTrimmed === "" ? undefined : filterTrimmed,
    ackPolicy: effectiveAckPolicy,
    deliverPolicy: init ? init.deliverPolicy : deliverPolicy,
    optStartSeq: init ? init.optStartSeq : deliverPolicy === "byStartSequence" ? (nStartSeq ?? undefined) : undefined,
    // <input type="datetime-local"> has no timezone — treat it as local time.
    optStartTime: init
      ? init.optStartTime
      : deliverPolicy === "byStartTime" && startTime !== ""
        ? new Date(startTime).toISOString()
        : undefined,
    deliverSubject: consumerType === "push" ? deliverSubjectTrimmed : undefined,
    deliverGroup: consumerType === "push" && deliverGroup.trim() !== "" ? deliverGroup.trim() : undefined,
    maxDeliver: nMaxDeliver ?? undefined,
    ackWaitSeconds: typeof nAckWaitMs === "number" ? Math.max(1, Math.ceil(nAckWaitMs / 1000)) : undefined,
    maxAckPending: nMaxAckPending ?? undefined,
  };
  const changes = init ? consumerEditDiff(init, config) : [];

  const canSubmit =
    stream !== null &&
    durableName.trim() !== "" &&
    !/[\s.*>]/.test(durableName.trim()) &&
    !save.isPending &&
    (isEdit || deliverPolicy !== "byStartSequence" || typeof nStartSeq === "number") &&
    (isEdit || deliverPolicy !== "byStartTime" || startTime !== "") &&
    (!isEdit || changes.length > 0) &&
    nMaxAckPending !== null &&
    (consumerType !== "push" || deliverSubjectTrimmed !== "") &&
    !deliverSubjectCycle &&
    nMaxDeliver !== null &&
    nAckWaitMs !== null;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (canSubmit) save.mutate(config);
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Stream">
          <Select
            recentKind="stream"
            value={stream ?? ""}
            onChange={setPickedStream}
            options={streamNames.map((n) => ({ value: n, label: n }))}
            disabled={isEdit || streamNames.length === 0}
            placeholder="No streams"
          />
        </Field>
        <Field
          label="Type"
          hint={isEdit ? LOCKED_HINT : consumerType === "pull" ? "Clients fetch batches (Consumer Lab)." : "Server pushes to a subject (Live Tail)."}
        >
          <Select
            disabled={isEdit}
            value={consumerType}
            onChange={(v) => setConsumerType(v as "pull" | "push")}
            options={[
              { value: "pull", label: "Pull" },
              { value: "push", label: "Push" },
            ]}
          />
        </Field>
      </div>

      <Field
        label="Durable name"
        hint={isEdit ? LOCKED_HINT : "Survives restarts and remembers its position."}
        error={/[\s.*>]/.test(durableName.trim()) ? "No spaces, dots, * or >." : null}
      >
        <input
          className="field font-mono read-only:opacity-60"
          value={durableName}
          onChange={(e) => setDurableName(e.target.value)}
          placeholder="worker"
          ref={nameRef}
          readOnly={isEdit}
          spellCheck={false}
        />
      </Field>

      {isWorkQueue && !isEdit && (
        <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-2xs text-content">
          <span className="font-medium">Work queue stream:</span> each message goes to exactly one consumer, so ack policy is
          locked to Explicit. If another consumer already covers these subjects the server rejects this one; use a
          non-overlapping filter.
        </p>
      )}

      {filterList.length > 0 ? (
        <Field label="Filter subjects" hint="Set as a list on this consumer. Studio keeps it as it is.">
          <input className="field font-mono opacity-60" value={filterList.join(", ")} readOnly />
        </Field>
      ) : (
        <Field
          label="Filter subject (optional)"
          hint={streamSubjects.length > 0 ? `Stream carries: ${streamSubjects.join(", ")}` : "Blank = every subject in the stream."}
        >
          <SubjectInput
            connId={connId}
            aria-label="Filter subject"
            value={filterSubject}
            onChange={setFilterSubject}
            placeholder="orders.eu.>"
            within={streamSubjects}
          />
        </Field>
      )}
      {filterMismatch && (
        <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-2xs text-content">
          <span className="font-medium">Heads up:</span> “{filterTrimmed}” matches none of the stream's subjects. NATS accepts it,
          but the consumer will never receive anything.
        </p>
      )}

      {consumerType === "push" && (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Deliver subject"
            error={
              deliverSubjectCycle
                ? `Overlaps the stream's own subjects (${streamSubjects.join(", ")}): a delivery loop the server rejects.`
                : null
            }
          >
            <input className="field font-mono" value={deliverSubject} onChange={(e) => setDeliverSubject(e.target.value)} placeholder="deliver.orders" spellCheck={false} />
          </Field>
          <Field label="Queue group (optional)" hint="Load-balance across subscribers.">
            <input className="field font-mono" value={deliverGroup} onChange={(e) => setDeliverGroup(e.target.value)} placeholder="workers" spellCheck={false} />
          </Field>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Deliver from" hint={isEdit ? LOCKED_HINT : undefined}>
          <Select
            disabled={isEdit}
            value={deliverPolicy}
            onChange={setDeliverPolicy}
            options={[
              { value: "all", label: "All (replay everything)" },
              { value: "new", label: "New only" },
              { value: "last", label: "Last message" },
              { value: "lastPerSubject", label: "Last per subject" },
              { value: "byStartSequence", label: "Sequence…" },
              { value: "byStartTime", label: "Time…" },
            ]}
          />
        </Field>
        <Field
          label="Ack policy"
          hint={
            isEdit
              ? LOCKED_HINT
              : isWorkQueue
                ? "Locked for work queues."
                : effectiveAckPolicy === "none"
                  ? "Fire and forget, no redelivery."
                  : undefined
          }
        >
          <Select
            value={effectiveAckPolicy}
            onChange={setAckPolicy}
            disabled={isEdit || isWorkQueue}
            options={[
              { value: "explicit", label: "Explicit" },
              { value: "all", label: "All (cumulative)" },
              { value: "none", label: "None" },
            ]}
          />
        </Field>
      </div>
      {deliverPolicy === "byStartSequence" && (
        <Field label="Start sequence" error={nStartSeq === null ? "Not a valid sequence." : null} hint={isEdit ? LOCKED_HINT : undefined}>
          <input
            className="field font-mono read-only:opacity-60"
            value={startSeq}
            onChange={(e) => setStartSeq(e.target.value)}
            placeholder="233"
            inputMode="numeric"
            readOnly={isEdit}
          />
        </Field>
      )}
      {isEdit && init.optStartTime && (
        <Field label="Start time" hint={LOCKED_HINT}>
          <input className="field font-mono opacity-60" value={init.optStartTime} readOnly />
        </Field>
      )}
      {!isEdit && deliverPolicy === "byStartTime" && (
        <Field label="Start time (local)">
          <input type="datetime-local" className="field font-mono" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
        </Field>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="Max deliver" error={nMaxDeliver === null ? "Not a valid count." : null} hint="Attempts before giving up. Blank = ∞.">
          <input className="field font-mono" value={maxDeliver} onChange={(e) => setMaxDeliver(e.target.value)} placeholder="5" />
        </Field>
        <Field label="Ack wait" error={nAckWaitMs === null ? "Not a valid duration." : null} hint="Before redelivery. Default 30s.">
          <input className="field font-mono" value={ackWait} onChange={(e) => setAckWait(e.target.value)} placeholder="30s" />
        </Field>
        <Field
          label="Max ack pending"
          error={nMaxAckPending === null ? "Not a valid count." : null}
          hint="Unacked messages in flight before delivery pauses. Default 1000."
        >
          <input className="field font-mono" value={maxAckPending} onChange={(e) => setMaxAckPending(e.target.value)} placeholder="1000" />
        </Field>
      </div>

      <details className="rounded-lg border border-border">
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted hover:text-content">
          Preview as JSON / CLI
        </summary>
        <div className="border-t border-border p-3">
          <CodeBlock code={cliRecipe("consumer", `${config.durableName || "CONSUMER"}.json`, consumerConfigApi(config), stream ?? "STREAM")} />
        </div>
      </details>

      {isEdit && <ChangePreview changes={changes} />}
      {save.isError && <p className="text-xs text-danger">{errorMessage(save.error)}</p>}
      <Button type="submit" icon={isEdit ? "check" : "plus"} className="w-full" disabled={!canSubmit}>
        {isEdit
          ? save.isPending
            ? "Saving…"
            : changes.length === 0
              ? "No changes"
              : `Save ${changes.length} change${changes.length === 1 ? "" : "s"}`
          : save.isPending
            ? "Creating…"
            : "Create consumer"}
      </Button>
    </form>
  );
}
