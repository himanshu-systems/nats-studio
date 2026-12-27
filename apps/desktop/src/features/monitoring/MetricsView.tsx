import { accessFor } from "../../lib/access";
import { Fragment, useEffect, useRef, useState, type ReactNode, type JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ipc, type ConnInfoDto, type ConnzDto, type VarzDto } from "@bindings";
import { Badge, Button, cx, EmptyState, Panel, SearchInput } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { InfoTip } from "../../components/InfoTip";
import { LineChart } from "../../components/Chart";
import { useActiveConnection } from "../../lib/activeConnection";
import { useMonitorUrl } from "../../lib/monitorUrl";
import { useInFront } from "../../lib/inFront";
import { useUiStore } from "../../lib/uiStore";
import { useTrafficRates, HISTORY_WINDOW_MS, type TrafficRates } from "../../lib/useTrafficRates";
import { fmtByteRate, fmtCpu, fmtInt, fmtMsgRate, fmtPerSec, parseServerTime } from "../../lib/monitorMetrics";
import { fmtBytes } from "../jetstream/jsFormat";
import { UsageBar } from "../jetstream/jsUi";
import { IN_COLOR, MetricLabel, MetricTile, OUT_COLOR, spaceDuration, splitUnit } from "./monitorUi";
import { clientRates, filterClients, fmtGoDuration, PENDING_WARN_BYTES, sortClients, type ClientRate, type ClientSort } from "./clientRates";
import { useTimeFormat } from "../../lib/time";

/** Poll cadence for /varz and /connz while this view is on screen. */
export const METRICS_POLL_MS = 1000;

/** Which server the monitoring endpoint turned out to be. */
type Target =
  | { kind: "checking" }
  | { kind: "unreachable"; error: unknown }
  /** It answers as another server than the one this connection is on. */
  | { kind: "other"; serverName: string }
  | { kind: "ok" };

export function MetricsView(): JSX.Element {
  const times = useTimeFormat();
  const { active } = useActiveConnection();
  const info = active?.status === "connected" ? active.serverInfo : undefined;
  const { url, isCustom } = useMonitorUrl();
  const connectionId = active?.connectionId;
  const { readBlocked } = accessFor(active?.authority);
  const editProfile = useUiStore((s) => s.editProfile);
  const [paused, setPaused] = useState(false);

  // Views stay mounted once visited: poll only while Metrics is on screen.
  // Not "is the view Metrics": that also holds for hidden pages of other connections.
  const isActive = useInFront();
  const every = paused ? false : METRICS_POLL_MS;

  const varz = useQuery({
    queryKey: ["monitor", "varz", url, connectionId],
    queryFn: () => ipc.monitor.varz({ connectionId, baseUrl: url }),
    refetchInterval: every,
    enabled: isActive && !readBlocked,
  });
  const v = varz.data;
  const target: Target = varz.isError
    ? { kind: "unreachable", error: varz.error }
    : !v
      ? { kind: "checking" }
      : info && v.serverName !== info.serverName
        ? { kind: "other", serverName: v.serverName }
        : { kind: "ok" };
  // A guessed URL that answers as another server is a wrong guess: don't
  // draw its numbers as this server's. A URL set on purpose is shown, named.
  const show = v !== undefined && (target.kind === "ok" || (target.kind === "other" && isCustom));

  const connz = useQuery({
    queryKey: ["monitor", "connz", url, "details", connectionId],
    queryFn: () => ipc.monitor.connz({ connectionId, baseUrl: url, details: true }),
    refetchInterval: every,
    enabled: isActive && show && !readBlocked,
  });
  const traffic = useTrafficRates(show ? v : undefined, show ? connz.data : undefined);
  const rates = useClientRates(show ? connz.data : undefined);

  const [refreshing, setRefreshing] = useState(false);
  const refresh = (): void => {
    setRefreshing(true);
    void Promise.allSettled([varz.refetch(), connz.refetch()]).finally(() => setRefreshing(false));
  };
  const setUrl = active ? (): void => editProfile({ id: active.profileId, field: "monitorUrl" }) : undefined;

  if (readBlocked) {
    return (
      <EmptyState title="Write-only connection">
        This view shows the server's figures, which this connection's access level doesn't allow. {readBlocked}
      </EmptyState>
    );
  }

  return (
    <div className="h-full overflow-auto">
      <div className="mx-auto max-w-[1400px] space-y-7 px-6 py-6">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-3">
            <div className="flex items-center gap-2.5">
              <h2 className="truncate text-xl font-semibold text-content">{(show ? v?.serverName : info?.serverName) || "Server metrics"}</h2>
              {show && (paused ? <Badge>Paused</Badge> : <Badge tone="positive">Live</Badge>)}
            </div>
            <dl className="flex flex-wrap gap-x-8 gap-y-2">
              {v && show && <Fact label="NATS version">{v.version}</Fact>}
              {v && show && (
                <Fact label="Up" tip="Time since the server process started (/varz uptime). Every counter on this page restarts from zero with it.">
                  <span title={Number.isFinite(parseServerTime(v.start)) ? `since ${times.dateTime(parseServerTime(v.start))}` : undefined}>
                    {spaceDuration(v.uptime || "—")}
                  </span>
                </Fact>
              )}
              <Fact
                label={isCustom ? "Monitoring endpoint" : "Monitoring endpoint (assumed)"}
                tip={
                  isCustom
                    ? "Set in the connection profile. Every number here is read from its /varz and /connz."
                    : "Not set in the profile, so Studio assumes the server's host with the usual port 8222. Every number here is read from its /varz and /connz."
                }
              >
                {url}
              </Fact>
            </dl>
          </div>
          <div className="flex items-center gap-2">
            {setUrl && target.kind === "ok" && (
              <Button size="sm" variant="ghost" icon="pencil" onClick={setUrl}>
                {isCustom ? "Change URL" : "Set monitoring URL"}
              </Button>
            )}
            <Button size="sm" variant="outline" icon={paused ? "replay" : "clock"} onClick={() => setPaused((p) => !p)} disabled={!show}>
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button size="sm" variant="outline" icon="replay" iconClassName={refreshing ? "animate-spin" : undefined} onClick={refresh} disabled={refreshing}>
              Refresh
            </Button>
          </div>
        </header>

        <TargetNotice target={target} url={url} isCustom={isCustom} connectedTo={info?.serverName} hasConnection={active !== undefined} onSetUrl={setUrl} />

        {show && v && (
          <>
            <TrafficSection traffic={traffic} />
            <ClientsSection
              connz={connz.data}
              rates={rates}
              myCid={target.kind === "ok" ? info?.clientId : undefined}
              loading={connz.isLoading}
              error={connz.isError}
            />
            <ServerSection v={v} clientSubs={connz.data?.connections.reduce((a, c) => a + c.subscriptions, 0)} listed={connz.data?.connections.length} />
            {v.jetstream && <JetStreamSection js={v.jetstream} />}
          </>
        )}
      </div>
    </div>
  );
}

/** Per-client rates between the last two /connz snapshots. */
function useClientRates(cur: ConnzDto | undefined): Map<number, ClientRate> {
  const prev = useRef<ConnzDto | undefined>(undefined);
  const [rates, setRates] = useState<Map<number, ClientRate>>(new Map());
  useEffect(() => {
    if (!cur || prev.current?.now === cur.now) return;
    setRates(clientRates(prev.current, cur));
    prev.current = cur;
  }, [cur]);
  return rates;
}

function Fact({ label, tip, children }: { label: string; tip?: string; children: ReactNode }): JSX.Element {
  return (
    <div>
      <dt className="flex items-center gap-1 text-xs text-muted">
        {label}
        {tip && <InfoTip text={tip} />}
      </dt>
      <dd className="font-mono text-sm text-content">{children}</dd>
    </div>
  );
}

// --- which server -------------------------------------------------------------------------------

function TargetNotice(props: {
  target: Target;
  url: string;
  isCustom: boolean;
  connectedTo?: string;
  hasConnection: boolean;
  onSetUrl?: () => void;
}): JSX.Element | null {
  const action = props.onSetUrl && (
    <Button size="sm" variant="outline" icon="pencil" onClick={props.onSetUrl}>
      Set monitoring URL
    </Button>
  );
  const lit = (s: string): JSX.Element => <code className="font-mono text-content">{s}</code>;
  switch (props.target.kind) {
    case "checking":
      return (
        <EmptyState title="Reading the monitoring endpoint…">
          Asking {lit(`${props.url}/varz`)} for the server's numbers.
        </EmptyState>
      );
    case "unreachable": {
      const err = props.target.error;
      const why = err instanceof Error ? err.message : err != null ? String(err) : "";
      return (
        <Notice tone="warn" title={`Nothing answers at ${props.url}`} action={action}>
          <p>
            {props.isCustom
              ? "Check the monitoring URL in the connection profile, and that the server is running."
              : "That address is a guess: the server's host with the usual port 8222. Set the right one in the profile, or start the server with monitoring on (-m 8222, or http_port in its config)."}
          </p>
          {why && <p className="mt-1 break-all font-mono text-xs text-faint">{why}</p>}
        </Notice>
      );
    }
    case "other":
      return props.isCustom ? (
        <Notice tone="info" title={`Showing ${props.target.serverName}, not the server you're connected to`} action={action}>
          {lit(props.url)} answers as {lit(props.target.serverName)}; this connection is on {lit(props.connectedTo ?? "?")}. The numbers below are{" "}
          {props.target.serverName}'s, and your own connection isn't among its clients.
        </Notice>
      ) : (
        <Notice tone="warn" title="The assumed monitoring endpoint is another server" action={action}>
          {lit(props.url)} answers as {lit(props.target.serverName)}, but this connection is on {lit(props.connectedTo ?? "?")}. Its numbers are hidden
          so they aren't taken for this server's. Set this server's monitoring URL in the profile.
        </Notice>
      );
    default:
      return props.hasConnection ? null : (
        <Notice tone="info" title="Not connected">
          Showing the server at {lit(props.url)}, the local default. Connect to a profile to see its server here.
        </Notice>
      );
  }
}

function Notice(props: { tone: "warn" | "info"; title: string; children: ReactNode; action?: ReactNode }): JSX.Element {
  return (
    <div
      role={props.tone === "warn" ? "alert" : "status"}
      className={cx(
        "flex flex-wrap items-start gap-3 rounded-lg border px-4 py-3",
        props.tone === "warn" ? "border-warning/30 bg-warning/10" : "border-border bg-surface-2",
      )}
    >
      <Icon name={props.tone === "warn" ? "alert" : "info"} size={16} className={cx("mt-0.5 shrink-0", props.tone === "warn" ? "text-warning" : "text-muted")} />
      <div className="min-w-0 flex-1 space-y-1 text-sm text-muted">
        <p className="font-medium text-content">{props.title}</p>
        <div>{props.children}</div>
      </div>
      {props.action}
    </div>
  );
}

// --- traffic ------------------------------------------------------------------------------------

function TrafficSection({ traffic }: { traffic: TrafficRates }): JSX.Element {
  const { rates, history, latest, lastReset } = traffic;
  const fromServer = latest?.source !== "connections";
  const totalNote = fromServer ? "since server start" : "on current connections";
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <MetricLabel tip="Rates are the change in the server's cumulative counters between two polls, divided by the time between them on the server's own clock. Route, gateway and leaf node traffic between servers is excluded.">
          Client traffic
        </MetricLabel>
        <span className="text-2xs text-faint">
          {lastReset === "restart" ? "Server restarted: counters reset, chart started over." : `Per second, last ${HISTORY_WINDOW_MS / 1000} s`}
        </span>
      </div>
      {!fromServer && (
        <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
          This server does not report client-only counters in /varz, so traffic is summed over the connections that are open right now. Messages
          from connections that close between polls are missed.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <TrafficCard
          title="Messages"
          tip="Messages clients published to this server (in) and messages it delivered to clients (out), per second (/varz in_client_msgs, out_client_msgs). One message delivered to 3 subscribers is 1 in and 3 out."
          inRate={rates?.inMsgs}
          outRate={rates?.outMsgs}
          split={(n) => [fmtPerSec(n), "msg/s"]}
          testPrefix="Messages"
          history={history.map((h) => [h.atMs, h.inMsgs, h.outMsgs])}
          formatY={(n) => fmtPerSec(n)}
          formatValue={fmtMsgRate}
          scale="decimal"
          totals={latest ? [`${fmtInt(latest.inMsgs)} msgs ${totalNote}`, `${fmtInt(latest.outMsgs)} msgs ${totalNote}`] : undefined}
        />
        <TrafficCard
          title="Bytes"
          tip="Message payload and header bytes from and to clients, per second (/varz in_client_bytes, out_client_bytes). Protocol overhead isn't counted. Binary units: 1 KiB = 1024 B."
          inRate={rates?.inBytes}
          outRate={rates?.outBytes}
          split={(n) => splitUnit(fmtByteRate(n))}
          testPrefix="Bytes"
          history={history.map((h) => [h.atMs, h.inBytes, h.outBytes])}
          formatY={(n) => fmtBytes(n)}
          formatValue={fmtByteRate}
          scale="binary"
          totals={latest ? [`${fmtBytes(latest.inBytes)} ${totalNote}`, `${fmtBytes(latest.outBytes)} ${totalNote}`] : undefined}
        />
      </div>
    </section>
  );
}

function TrafficCard(props: {
  title: string;
  tip: string;
  inRate?: number;
  outRate?: number;
  split: (n: number) => [string, string];
  testPrefix: string;
  history: [number, number, number][];
  formatY: (n: number) => string;
  formatValue: (n: number) => string;
  scale: "decimal" | "binary";
  totals?: [string, string];
}): JSX.Element {
  const enough = props.history.length > 1;
  const big = (label: string, color: string, n: number | undefined, dashed: boolean): JSX.Element => {
    const [value, unit] = n == null ? ["—", ""] : props.split(n);
    return (
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs text-muted">
          <svg width="14" height="6" aria-hidden className="shrink-0">
            <line x1="1" y1="3" x2="13" y2="3" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray={dashed ? "3 3" : undefined} />
          </svg>
          {label}
        </div>
        <div className="flex items-baseline gap-1" data-testid={`rate-${props.testPrefix} ${label}`}>
          <span className="text-2xl font-semibold tabular-nums text-content">{value}</span>
          {unit && <span className="text-xs font-medium text-muted">{unit}</span>}
        </div>
      </div>
    );
  };
  return (
    <Panel className="p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <MetricLabel tip={props.tip}>{props.title}</MetricLabel>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-4">
        {big("in", IN_COLOR, props.inRate, false)}
        {big("out", OUT_COLOR, props.outRate, true)}
      </div>
      {enough ? (
        <LineChart
          series={[
            { label: "in", values: props.history.map((h) => h[1]), color: IN_COLOR },
            { label: "out", values: props.history.map((h) => h[2]), color: OUT_COLOR, dashed: true },
          ]}
          times={props.history.map((h) => h[0])}
          windowMs={HISTORY_WINDOW_MS}
          formatValue={props.formatValue}
          height={140}
          area
          niceScale={props.scale}
          formatY={props.formatY}
        />
      ) : (
        <div className="flex h-[140px] items-center justify-center text-xs text-faint">Collecting samples…</div>
      )}
      {props.totals && (
        <div className="mt-2 grid grid-cols-2 gap-4 text-2xs tabular-nums text-muted">
          <span>{props.totals[0]}</span>
          <span>{props.totals[1]}</span>
        </div>
      )}
    </Panel>
  );
}

// --- clients ------------------------------------------------------------------------------------

const COLUMNS: { key: ClientSort; label: string; tip?: string }[] = [
  { key: "inMsgs", label: "In msg/s", tip: "Messages this client published, per second, between the last two polls of /connz." },
  { key: "outMsgs", label: "Out msg/s", tip: "Messages the server delivered to this client, per second." },
  { key: "inBytes", label: "In B/s" },
  { key: "outBytes", label: "Out B/s" },
  { key: "subs", label: "Subs", tip: "Subscriptions this client holds. Expand the row to see their subjects." },
  {
    key: "pending",
    label: "Pending",
    tip: "Bytes the server has queued for this client and not yet written to it. If it reaches the server's max_pending (64 MiB by default), the client is cut off as a slow consumer.",
  },
];

function ClientsSection(props: { connz?: ConnzDto; rates: Map<number, ClientRate>; myCid?: number; loading: boolean; error: boolean }): JSX.Element {
  const [sort, setSort] = useState<ClientSort>("activity");
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const all = props.connz?.connections ?? [];
  const rows = sortClients(filterClients(all, filter), props.rates, sort);
  const total = props.connz?.total ?? all.length;
  const rate = (n: number | undefined, fmt: (n: number) => string): string => (n == null ? "—" : fmt(n));

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MetricLabel tip="Client connections on this server (/connz), with their traffic over the last poll. Click a row for its subscriptions and details.">
          {props.connz ? `Clients (${fmtInt(total)}${total > all.length ? `, first ${fmtInt(all.length)} listed` : ""})` : "Clients"}
        </MetricLabel>
        <div className="flex items-center gap-3">
          {sort !== "activity" && (
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setSort("activity")}>
              Sort by activity
            </button>
          )}
          {all.length > 6 && (
            <div className="w-64">
              <SearchInput value={filter} onChange={setFilter} placeholder="Filter by name, user, address, subject" />
            </div>
          )}
        </div>
      </div>
      {props.error ? (
        <p className="text-sm text-warning">Couldn't read /connz from the monitoring endpoint.</p>
      ) : props.loading ? (
        <p className="text-sm text-muted">Reading clients…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{filter ? "No client matches the filter." : "No client connections."}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">
                  <SortButton active={sort === "name"} onClick={() => setSort("name")}>
                    Client
                  </SortButton>
                </th>
                <th className="whitespace-nowrap px-3 py-2 font-medium">Account / user</th>
                {COLUMNS.map((c) => (
                  <th key={c.key} className="whitespace-nowrap px-3 py-2 text-right font-medium" aria-sort={sort === c.key ? "descending" : undefined}>
                    <span className="inline-flex items-center gap-1">
                      <SortButton active={sort === c.key} onClick={() => setSort(c.key)}>
                        {c.label}
                      </SortButton>
                      {c.tip && <InfoTip text={c.tip} />}
                    </span>
                  </th>
                ))}
                <th className="whitespace-nowrap px-3 py-2 text-right font-medium">Round trip</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const r = props.rates.get(c.cid);
                const mine = props.myCid != null && c.cid === props.myCid;
                const expanded = open === c.cid;
                return (
                  <Fragment key={c.cid}>
                    <tr
                      className={cx("cursor-pointer border-b border-border/50", mine ? "bg-accent/5" : "hover:bg-surface-2/50", expanded && "bg-surface-2/60")}
                      onClick={() => setOpen(expanded ? null : c.cid)}
                    >
                      <td className="px-3 py-1.5">
                        <button
                          type="button"
                          className="flex items-center gap-1.5 text-left"
                          aria-expanded={expanded}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpen(expanded ? null : c.cid);
                          }}
                        >
                          <Icon name="dot" size={12} className={cx("shrink-0", (r?.inMsgs ?? 0) + (r?.outMsgs ?? 0) > 0 ? "text-positive" : "text-faint")} />
                          <span className="font-medium text-content">{c.name || <span className="font-normal text-faint">unnamed</span>}</span>
                          <span className="font-mono text-faint">#{c.cid}</span>
                          {mine && <Badge tone="accent">You</Badge>}
                        </button>
                      </td>
                      <td className="px-3 py-1.5 font-mono text-muted">
                        {[c.account, c.authorizedUser].filter(Boolean).join(" / ") || <span className="text-faint">—</span>}
                      </td>
                      <Num>{rate(r?.inMsgs, fmtPerSec)}</Num>
                      <Num>{rate(r?.outMsgs, fmtPerSec)}</Num>
                      <Num>{rate(r?.inBytes, fmtByteRate)}</Num>
                      <Num>{rate(r?.outBytes, fmtByteRate)}</Num>
                      <Num>{fmtInt(c.subscriptions)}</Num>
                      <Num tone={c.pendingBytes >= PENDING_WARN_BYTES ? "warning" : undefined}>{c.pendingBytes > 0 ? fmtBytes(c.pendingBytes) : "0"}</Num>
                      <Num>{c.rtt ? fmtGoDuration(c.rtt) : "—"}</Num>
                    </tr>
                    {expanded && (
                      <tr className="border-b border-border/50 bg-surface-2/40">
                        <td colSpan={COLUMNS.length + 3} className="px-3 py-3">
                          <ClientDetail c={c} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SortButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }): JSX.Element {
  return (
    <button type="button" onClick={onClick} className={cx("hover:text-content", active && "text-content underline underline-offset-4")}>
      {children}
    </button>
  );
}

function Num({ children, tone }: { children: ReactNode; tone?: "warning" }): JSX.Element {
  return <td className={cx("whitespace-nowrap px-3 py-1.5 text-right font-mono tabular-nums", tone === "warning" ? "text-warning" : "text-content")}>{children}</td>;
}

function ClientDetail({ c }: { c: ConnInfoDto }): JSX.Element {
  const facts: [string, string | undefined][] = [
    ["Address", `${c.ip}:${c.port}`],
    ["Library", c.lang ? `${c.lang}${c.version ? ` ${c.version}` : ""}` : undefined],
    ["TLS", c.tlsVersion],
    ["Connected for", c.uptime],
    ["Idle for", c.idle],
    ["Totals", `${fmtInt(c.inMsgs)} msgs in (${fmtBytes(c.inBytes)}), ${fmtInt(c.outMsgs)} out (${fmtBytes(c.outBytes)})`],
  ];
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-muted">{k}</dt>
              <dd className="font-mono text-content">{v}</dd>
            </Fragment>
          ))}
      </dl>
      <div className="space-y-1.5">
        <p className="text-muted">Subscribed to {c.subscriptionsList.length > 0 ? `(${fmtInt(c.subscriptionsList.length)})` : ""}</p>
        {c.subscriptionsList.length === 0 ? (
          <p className="text-faint">{c.subscriptions > 0 ? "Not listed by the server." : "Nothing."}</p>
        ) : (
          <ul className="flex max-h-40 flex-wrap gap-1.5 overflow-auto">
            {[...c.subscriptionsList].sort((a, b) => a.localeCompare(b)).map((s, i) => (
              <li key={`${s}-${i}`} className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-2xs text-content">
                {s}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// --- server and JetStream -----------------------------------------------------------------------

function ServerSection({ v, clientSubs, listed }: { v: VarzDto; clientSubs?: number; listed?: number }): JSX.Element {
  const cpu = fmtCpu(v.cpu, v.cores);
  const [memNum, memUnit] = splitUnit(fmtBytes(v.mem));
  const links = [v.routes > 0 && `${v.routes} routes`, v.leafnodes > 0 && `${v.leafnodes} leaf nodes`].filter(Boolean).join(", ");
  return (
    <section className="space-y-3">
      <MetricLabel>Server</MetricLabel>
      <div className="grid grid-cols-2 gap-x-8 gap-y-4 border-t border-border pt-3 sm:grid-cols-3 xl:grid-cols-5">
        <MetricTile
          label="Connections"
          tip="Client connections open now (/varz connections). Cluster routes and leaf nodes are not clients and are listed separately."
          value={fmtInt(v.connections)}
          unit={v.maxConnections > 0 ? `/ ${fmtInt(v.maxConnections)} max` : undefined}
          sub={links || `${fmtInt(v.totalConnections)} accepted since start`}
          tone={v.maxConnections > 0 && v.connections / v.maxConnections >= 0.9 ? "warning" : "default"}
        />
        <MetricTile
          label="Subscriptions"
          tip="All subscriptions on the server across every account (/varz subscriptions), including internal ones the server creates for the system account, JetStream and service imports. Client-held subscriptions are summed from /connz."
          value={fmtInt(v.subscriptions)}
          sub={clientSubs != null ? `${fmtInt(clientSubs)} held by ${fmtInt(listed ?? 0)} clients` : "incl. server-internal"}
        />
        <MetricTile
          label="Slow consumers"
          tip="Times since server start that a client fell so far behind that the server dropped it or its messages (/varz slow_consumers). Cumulative: it does not go down when the client recovers. Watch Pending in the clients table to see who is falling behind."
          value={fmtInt(v.slowConsumers)}
          sub="since server start"
          tone={v.slowConsumers > 0 ? "warning" : "default"}
        />
        <MetricTile
          label="CPU"
          tip={`Server process CPU as a percentage of one core (/varz cpu). It can exceed 100% on a multi-core host; the ceiling here is ${fmtInt(v.cores * 100)}% (${v.cores} cores).`}
          value={cpu.perCore.replace("%", "")}
          unit="% of 1 core"
          sub={cpu.share ?? undefined}
        />
        <MetricTile
          label="Memory"
          tip="Resident memory (RSS) of the server process (/varz mem). Binary units: 1 MiB = 1,048,576 bytes."
          value={memNum}
          unit={memUnit}
          sub="resident (RSS)"
        />
      </div>
    </section>
  );
}

function JetStreamSection({ js }: { js: NonNullable<VarzDto["jetstream"]> }): JSX.Element {
  const errPct = js.apiTotal > 0 ? (js.apiErrors / js.apiTotal) * 100 : 0;
  return (
    <section className="space-y-3">
      <MetricLabel tip="JetStream usage on this server across all accounts (/varz jetstream), against the server's configured limits.">
        JetStream on this server
      </MetricLabel>
      <Panel className="grid gap-5 p-4 md:grid-cols-3">
        <UsageBar label="File storage" used={js.storage} limit={js.maxStorage || undefined} fmt={fmtBytes} />
        <UsageBar label="Memory storage" used={js.memory} limit={js.maxMemory || undefined} fmt={fmtBytes} />
        <div className="space-y-1 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-muted">API requests since start</span>
            <span className="font-mono tabular-nums text-content">{fmtInt(js.apiTotal)}</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex items-center gap-1 text-muted">
              API errors
              <InfoTip text="JetStream API requests the server answered with an error (/varz jetstream api errors): a missing stream, a refused setting, a permission. A rising count usually means a client keeps retrying something that can't work." />
            </span>
            <span className={`font-mono tabular-nums ${js.apiErrors > 0 ? "text-warning" : "text-content"}`}>
              {fmtInt(js.apiErrors)}
              {js.apiTotal > 0 && <span className="text-faint"> ({errPct < 0.1 && errPct > 0 ? "<0.1" : errPct.toFixed(1)}%)</span>}
            </span>
          </div>
        </div>
      </Panel>
    </section>
  );
}
