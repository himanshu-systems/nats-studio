import { useQuery } from "@tanstack/react-query";
import { ipc, type VarzDto } from "@bindings";
import { Badge, Button, EmptyState, Panel } from "../../components/ui";
import { useMonitorUrl } from "../../lib/monitorUrl";
import { useUiStore } from "../../lib/uiStore";
import { useTrafficRates, type TrafficRates } from "../../lib/useTrafficRates";
import { fmtByteRate, fmtCpu, fmtInt, fmtMsgRate, fmtPerSec, parseServerTime } from "../../lib/monitorMetrics";
import { fmtBytes } from "../jetstream/jsFormat";
import { UsageBar } from "../jetstream/jsUi";
import { IN_COLOR, MetricLabel, MetricTile, OUT_COLOR, RateChart, spaceDuration, splitUnit } from "./monitorUi";

/** Poll cadence for /varz and /connz while this view is on screen. */
export const METRICS_POLL_MS = 1000;

export function MetricsView(): JSX.Element {
  const { url, isCustom } = useMonitorUrl();
  const currentView = useUiStore((s) => s.view);
  const setView = useUiStore((s) => s.setView);

  // This view stays mounted in the background once visited (state
  // persistence across tabs); without this, its poll would keep running
  // forever, hitting the server every second even while looking at another
  // page entirely. Only poll while Metrics is the one actually on screen.
  const isActive = currentView === "metrics";

  const varz = useQuery({
    queryKey: ["monitor", "varz", url],
    queryFn: () => ipc.monitor.varz({ baseUrl: url }),
    refetchInterval: METRICS_POLL_MS,
    enabled: isActive,
  });
  // Per-connection listing: the client subscription count, and the traffic
  // fallback for servers whose /varz lacks the client-only counters.
  const connz = useQuery({
    queryKey: ["monitor", "connz", url],
    queryFn: () => ipc.monitor.connz({ baseUrl: url }),
    refetchInterval: METRICS_POLL_MS,
    enabled: isActive,
  });

  const data = varz.data;
  const traffic = useTrafficRates(varz.data, connz.data);
  const isRefreshing = varz.isFetching || connz.isFetching;
  const refetchAll = (): void => {
    void varz.refetch();
    void connz.refetch();
  };

  return (
    <div className="flex h-full flex-col gap-5 overflow-auto p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <MetricLabel tip="The server's HTTP monitoring port. Every number on this page is read from its /varz and /connz endpoints.">
            Monitoring endpoint
          </MetricLabel>
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono text-content">{url}</span>
            {!isCustom && (
              <button type="button" onClick={() => setView("connections")} className="text-accent hover:underline">
                set in Connections
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <Badge tone="neutral">
              {data.serverName || "server"} · v{data.version}
            </Badge>
          )}
          <Button
            size="sm"
            variant="outline"
            icon="replay"
            iconClassName={isRefreshing ? "animate-spin" : undefined}
            onClick={refetchAll}
            disabled={isRefreshing}
          >
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
      </div>

      {varz.isError ? (
        <EmptyState icon="alert" title="Cannot reach monitoring endpoint">
          Could not read <span className="font-mono">{url}/varz</span>. Ensure the NATS server was
          started with HTTP monitoring enabled (<span className="font-mono">-m 8222</span>).
        </EmptyState>
      ) : !data ? (
        <EmptyState icon="bolt" title="Loading metrics…">
          Polling the server monitoring endpoint every {METRICS_POLL_MS / 1000} second.
        </EmptyState>
      ) : (
        <>
          <TrafficSection traffic={traffic} />
          <ServerSection v={data} clientSubs={connz.data?.connections.reduce((a, c) => a + c.subscriptions, 0)} listed={connz.data?.connections.length} />
          {data.jetstream && <JetStreamSection js={data.jetstream} />}
        </>
      )}
    </div>
  );
}

function TrafficSection({ traffic }: { traffic: TrafficRates }): JSX.Element {
  const { rates, history, latest, lastReset } = traffic;
  const fromServer = latest?.source !== "connections";
  const span = history.length > 1 ? (history.at(-1)!.atMs - history[0]!.atMs) / 1000 : undefined;
  const totalNote = fromServer ? "since server start" : "on current connections";
  const msgTile = (n: number | undefined): [string, string] => (n == null ? ["—", "msg/s"] : [fmtPerSec(n), "msg/s"]);
  const byteTile = (n: number | undefined): [string, string] => (n == null ? ["—", "B/s"] : splitUnit(fmtByteRate(n)));
  const tiles = [
    {
      label: "Messages in",
      tip: "Messages clients published to this server, per second (/varz in_client_msgs). Route, gateway and leaf node traffic between servers is excluded.",
      vu: msgTile(rates?.inMsgs),
      total: latest ? `${fmtInt(latest.inMsgs)} msgs ${totalNote}` : undefined,
    },
    {
      label: "Messages out",
      tip: "Messages this server delivered to clients, per second (/varz out_client_msgs). One published message delivered to 3 subscribers counts 3 times here.",
      vu: msgTile(rates?.outMsgs),
      total: latest ? `${fmtInt(latest.outMsgs)} msgs ${totalNote}` : undefined,
    },
    {
      label: "Bytes in",
      tip: "Message payload and header bytes received from clients, per second (/varz in_client_bytes). Protocol overhead is not counted. Binary units: 1 KiB = 1024 B.",
      vu: byteTile(rates?.inBytes),
      total: latest ? `${fmtBytes(latest.inBytes)} ${totalNote}` : undefined,
    },
    {
      label: "Bytes out",
      tip: "Message payload and header bytes delivered to clients, per second (/varz out_client_bytes). Binary units: 1 KiB = 1024 B.",
      vu: byteTile(rates?.outBytes),
      total: latest ? `${fmtBytes(latest.outBytes)} ${totalNote}` : undefined,
    },
  ];
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <MetricLabel tip="Rates are the change in the server's cumulative counters between two polls, divided by the time between them on the server's own clock.">
          Client traffic
        </MetricLabel>
        <span className="text-[11px] text-faint">
          {lastReset === "restart"
            ? "Server restarted: counters reset, chart started over."
            : "Per second, averaged over the last poll interval"}
        </span>
      </div>
      {!fromServer && (
        <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning">
          This server does not report client-only counters in /varz, so traffic is summed over the connections that are
          open right now. Messages from connections that close between polls are missed.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <MetricTile key={t.label} label={t.label} tip={t.tip} value={t.vu[0]} unit={t.vu[1]} sub={t.total} testId={`rate-${t.label}`} />
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <RateChart
          title="Messages per second"
          lines={[
            { label: "in", color: IN_COLOR, values: history.map((h) => h.inMsgs), times: history.map((h) => h.atMs), current: rates ? fmtMsgRate(rates.inMsgs) : "—" },
            { label: "out", color: OUT_COLOR, values: history.map((h) => h.outMsgs), times: history.map((h) => h.atMs), current: rates ? fmtMsgRate(rates.outMsgs) : "—" },
          ]}
          formatY={(v) => fmtPerSec(v)}
          formatValue={fmtMsgRate}
          scale="decimal"
          spanSec={span}
        />
        <RateChart
          title="Bytes per second"
          lines={[
            { label: "in", color: IN_COLOR, values: history.map((h) => h.inBytes), times: history.map((h) => h.atMs), current: rates ? fmtByteRate(rates.inBytes) : "—" },
            { label: "out", color: OUT_COLOR, values: history.map((h) => h.outBytes), times: history.map((h) => h.atMs), current: rates ? fmtByteRate(rates.outBytes) : "—" },
          ]}
          formatY={(v) => fmtBytes(v)}
          formatValue={fmtByteRate}
          scale="binary"
          spanSec={span}
        />
      </div>
    </section>
  );
}

function ServerSection({ v, clientSubs, listed }: { v: VarzDto; clientSubs?: number; listed?: number }): JSX.Element {
  const cpu = fmtCpu(v.cpu, v.cores);
  const [memNum, memUnit] = splitUnit(fmtBytes(v.mem));
  const started = parseServerTime(v.start);
  const links = [v.routes > 0 && `${v.routes} routes`, v.leafnodes > 0 && `${v.leafnodes} leaf nodes`].filter(Boolean).join(" · ");
  return (
    <section className="space-y-3">
      <MetricLabel>Server</MetricLabel>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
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
          tip="Times since server start that a client fell so far behind that the server dropped it or its messages (/varz slow_consumers). Cumulative: it does not go down when the client recovers."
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
        <MetricTile
          label="Uptime"
          tip="Time since the server process started (/varz uptime). Every cumulative counter on this page restarts from zero when the server restarts."
          value={spaceDuration(v.uptime || "—")}
          sub={Number.isFinite(started) ? `since ${new Date(started).toLocaleString()}` : undefined}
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
            <span className="text-muted">API errors</span>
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
