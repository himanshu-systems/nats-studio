import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ConnectionStatus, ipc, type VarzDto } from "@bindings";
import { useActiveConnection } from "../../lib/activeConnection";
import { useMonitorUrl } from "../../lib/monitorUrl";
import { useUiStore } from "../../lib/uiStore";
import { useTrafficRates } from "../../lib/useTrafficRates";
import { fmtByteRate, fmtInt } from "../../lib/monitorMetrics";
import { fmtBytes } from "../jetstream/jsFormat";
import { IN_COLOR, MetricLabel, MetricTile, OUT_COLOR, RateChart } from "../monitoring/monitorUi";
import { Badge, Button, EmptyState, Panel, SectionLabel, StatusDot, statusMeta } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { LineChart } from "../../components/Chart";
import { RequireConnection } from "../../components/RequireConnection";
import { FEATURES, serverCaps, useJsAccount, type Feature } from "../../lib/serverCaps";
import { UsageBar } from "../jetstream/jsUi";
import { errorMessage } from "../messaging/message";

const ACCENT = "rgb(var(--c-accent))";
const fmtNum = fmtInt;

function fmtRtt(micros: number | undefined): string {
  if (micros == null) return "—";
  return micros < 1000 ? `${Math.round(micros)} µs` : `${(micros / 1000).toFixed(2)} ms`;
}

export function OverviewView(): JSX.Element {
  const { active } = useActiveConnection();
  const setView = useUiStore((s) => s.setView);
  if (!active) {
    return (
      <EmptyState
        icon="dashboard"
        title="No connection selected"
        action={
          <Button icon="link" onClick={() => setView("connections")}>
            Go to Connections
          </Button>
        }
      >
        Connect to a NATS server and its identity, health, data and topology appear here.
      </EmptyState>
    );
  }
  return <RequireConnection>{(connId) => <Dashboard connId={connId} />}</RequireConnection>;
}

function Dashboard({ connId }: { connId: string }): JSX.Element {
  const { active, activeId } = useActiveConnection();
  const currentView = useUiStore((s) => s.view);
  const setView = useUiStore((s) => s.setView);
  const info = active?.serverInfo;
  const connected = active?.status === ConnectionStatus.Connected;
  const meta = statusMeta(active?.status ?? ConnectionStatus.Disconnected);

  // Views stay mounted in the background (state persistence across tabs), but
  // that means an always-on poll would keep hitting the server forever after
  // a single visit — showing up as phantom "traffic" in the Client traffic chart
  // even with nothing actually being published. Only poll while this is the
  // instance the user is actually looking at; state (last-seen data) is kept
  // either way, and returning here refetches immediately (react-query's
  // default behavior when a query re-enables).
  const isActive = currentView === "overview" && activeId === connId;

  const { url, isCustom } = useMonitorUrl();
  const [rtt, setRtt] = useState<number[]>([]);

  // Poll streams so "Data stored" / "Streams" reflect publishes & new streams.
  // This is itself a JetStream API request/reply — real NATS traffic on our
  // own connection that /connz can't tell apart from application messages
  // (no subject-level breakdown). A slower interval keeps that self-generated
  // blip infrequent enough not to read as "getting messages" on the
  // Client traffic chart while still refreshing promptly enough to
  // reflect new publishes.
  const streams = useQuery({
    queryKey: ["streams", connId],
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: 15_000,
    enabled: isActive,
  });
  const varz = useQuery({
    queryKey: ["monitor", "varz", url],
    queryFn: () => ipc.monitor.varz({ baseUrl: url }),
    refetchInterval: 1000,
    enabled: isActive,
  });
  // Polled at the same 1s cadence as varz, for the client table (and the
  // traffic fallback on servers whose /varz lacks client-only counters).
  const connz = useQuery({
    queryKey: ["monitor", "connz", url],
    queryFn: () => ipc.monitor.connz({ baseUrl: url }),
    refetchInterval: 1000,
    enabled: isActive,
  });
  const v: VarzDto | undefined = varz.data;

  // Live RTT (µs) — paused while not the active view, for the same reason.
  useEffect(() => {
    if (!isActive) return;
    let alive = true;
    const tick = async (): Promise<void> => {
      try {
        const us = await ipc.connection.ping(connId);
        if (alive) setRtt((s) => [...s, us].slice(-48));
      } catch {
        /* transient */
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [connId, isActive]);

  // Client traffic rates from the server's cumulative client-only counters,
  // timed by the server clock (see lib/monitorMetrics).
  const traffic = useTrafficRates(varz.data, connz.data);
  const span = traffic.history.length > 1 ? (traffic.history.at(-1)!.atMs - traffic.history[0]!.atMs) / 1000 : undefined;

  const items = streams.data?.streams ?? [];
  const conns = connz.data?.connections ?? [];
  const clientSubs = conns.reduce((a, c) => a + c.subscriptions, 0);

  const totalStored = items.reduce((a, s) => a + s.state.bytes, 0);
  const totalMsgs = items.reduce((a, s) => a + s.state.messages, 0);
  const topStreams = [...items].sort((a, b) => b.state.bytes - a.state.bytes).slice(0, 6);
  const maxStreamBytes = Math.max(1, ...topStreams.map((s) => s.state.bytes));

  const isRefreshing = streams.isFetching || varz.isFetching || connz.isFetching;
  const refetchAll = (): void => {
    void streams.refetch();
    void varz.refetch();
    void connz.refetch();
  };

  const checks: { label: string; tone: "positive" | "warning" | "danger"; icon: string }[] = [
    connected ? { label: "Connected", tone: "positive", icon: "check" } : { label: meta.label, tone: "danger", icon: "x" },
    info?.jetstream ? { label: "JetStream", tone: "positive", icon: "check" } : { label: "No JetStream", tone: "warning", icon: "alert" },
    varz.isError ? { label: "Monitoring off", tone: "warning", icon: "alert" } : { label: "Monitoring", tone: "positive", icon: "check" },
    v && v.slowConsumers > 0 ? { label: `${v.slowConsumers} slow-consumer events`, tone: "warning", icon: "alert" } : { label: "No slow consumers", tone: "positive", icon: "check" },
  ];

  return (
    <div className="h-full space-y-5 overflow-auto p-5">
      {/* Server + health */}
      <Panel className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface-2 text-accent">
              <Icon name="server" size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-content">{active?.name}</h2>
                <StatusDot status={active?.status ?? ConnectionStatus.Disconnected} />
                <Badge tone={meta.tone}>{meta.label}</Badge>
              </div>
              <div className="mt-0.5 font-mono text-xs text-muted">
                {info ? `${info.serverName} · ${info.host}:${info.port} · v${info.version}` : "connecting…"}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1.5">
              {checks.map((c) => (
                <Badge key={c.label} tone={c.tone}>
                  <Icon name={c.icon} size={12} /> {c.label}
                </Badge>
              ))}
            </div>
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
        {active?.lastError && <p className="mt-3 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">{active.lastError}</p>}
      </Panel>

      {/* Data stored, client traffic, and round-trip — three equal, full-size panels */}
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel className="p-4">
          <div className="flex items-baseline justify-between">
            <MetricLabel tip="Bytes and messages held by the JetStream streams this connection's account can see (sum of each stream's state). Other accounts' streams are not included. Binary units: 1 KiB = 1024 B.">
              Stored in JetStream
            </MetricLabel>
            <div className="text-right">
              <div className="text-2xl font-semibold tabular-nums text-content">{fmtBytes(totalStored)}</div>
              <div className="text-[11px] text-muted">{fmtNum(totalMsgs)} messages</div>
            </div>
          </div>
          <div className="mt-3 space-y-1.5">
            {topStreams.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted">No streams — nothing stored yet.</p>
            ) : (
              topStreams.map((s) => (
                <div key={s.config.name} className="flex items-center gap-2 text-xs">
                  <span className="w-20 shrink-0 truncate text-muted" title={s.config.name}>{s.config.name}</span>
                  <div className="h-3 flex-1 overflow-hidden rounded bg-surface-2">
                    <div className="h-full rounded bg-accent/70" style={{ width: `${(s.state.bytes / maxStreamBytes) * 100}%` }} />
                  </div>
                  <span className="w-16 shrink-0 text-right tabular-nums text-content">{fmtBytes(s.state.bytes)}</span>
                </div>
              ))
            )}
          </div>
        </Panel>

        <RateChart
          title="Client traffic"
          tip="Bytes per second clients sent to (in) and received from (out) this server, from /varz in_client_bytes and out_client_bytes. Route, gateway and leaf node traffic between servers is excluded. In and out are shown separately: one message delivered to 3 subscribers is 1x in and 3x out."
          lines={[
            { label: "in", color: IN_COLOR, values: traffic.history.map((h) => h.inBytes), times: traffic.history.map((h) => h.atMs), current: traffic.rates ? fmtByteRate(traffic.rates.inBytes) : "—" },
            { label: "out", color: OUT_COLOR, values: traffic.history.map((h) => h.outBytes), times: traffic.history.map((h) => h.atMs), current: traffic.rates ? fmtByteRate(traffic.rates.outBytes) : "—" },
          ]}
          formatY={(b) => fmtBytes(b)}
          formatValue={fmtByteRate}
          scale="binary"
          height={120}
          spanSec={span}
        />

        <Panel className="p-4">
          <div className="flex items-baseline justify-between">
            <MetricLabel tip="Round-trip time of a PING/PONG from NATS Studio to the server over this connection, measured once per second.">
              Round-trip
            </MetricLabel>
            <div className="text-2xl font-semibold tabular-nums text-content">{fmtRtt(rtt.at(-1))}</div>
          </div>
          <div className="mt-3 h-[120px]">
            {rtt.length > 1 ? (
              <LineChart series={[{ label: "rtt", values: rtt, color: ACCENT }]} height={120} formatY={fmtRtt} />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-faint">sampling…</div>
            )}
          </div>
        </Panel>
      </div>

      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-3">
        <MetricTile
          label="Subscriptions"
          tip="All subscriptions on the server across every account (/varz subscriptions), including internal ones for the system account, JetStream and service imports. The client-held part is summed from /connz."
          value={v ? fmtNum(v.subscriptions) : "—"}
          sub={connz.data ? `${fmtNum(clientSubs)} held by clients, rest server-internal` : undefined}
        />
        <MetricTile
          label="Connections"
          tip="Client connections open on the server now (/varz connections), across all accounts. Cluster routes and leaf nodes are not counted."
          value={v ? fmtNum(v.connections) : "—"}
          sub={v ? `${fmtNum(v.totalConnections)} accepted since start` : undefined}
        />
        <MetricTile
          label="Streams"
          tip="JetStream streams visible to this connection's account."
          value={fmtNum(items.length)}
          sub={streams.data ? `${fmtNum(totalMsgs)} messages stored` : undefined}
        />
      </div>

      <Capabilities connId={connId} version={info?.version} jetstream={info?.jetstream ?? false} />

      {/* Clients */}
      <div>
        <SectionLabel>
          Clients on this server ({fmtNum(connz.data?.total ?? conns.length)}
          {connz.data && connz.data.total > conns.length ? `, first ${fmtNum(conns.length)} shown` : ""})
        </SectionLabel>
        <Panel className="mt-2 overflow-hidden p-0">
          {conns.length === 0 ? (
            <p className="p-4 text-xs text-muted">{varz.isError ? "Monitoring endpoint unreachable — start the server with -m 8222." : "No client connections reported."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-border bg-surface-2/50 text-muted">
                  <tr>
                    <Th>CID</Th>
                    <Th>Name</Th>
                    <Th>Address</Th>
                    <Th>Lang</Th>
                    <Th right>Subs</Th>
                    <Th right>Msgs in</Th>
                    <Th right>Msgs out</Th>
                    <Th right>Bytes in</Th>
                    <Th right>Bytes out</Th>
                    <Th right>Uptime</Th>
                  </tr>
                </thead>
                <tbody>
                  {conns.map((c) => (
                    <tr key={c.cid} className="border-b border-border/40 last:border-0 hover:bg-surface-2/40">
                      <Td mono>{c.cid}</Td>
                      <Td>{c.name || <span className="text-faint">—</span>}</Td>
                      <Td mono>{c.ip}:{c.port}</Td>
                      <Td>{c.lang ? `${c.lang}${c.version ? ` ${c.version}` : ""}` : <span className="text-faint">—</span>}</Td>
                      <Td right mono>{fmtNum(c.subscriptions)}</Td>
                      <Td right mono>{fmtNum(c.inMsgs)}</Td>
                      <Td right mono>{fmtNum(c.outMsgs)}</Td>
                      <Td right mono>{fmtBytes(c.inBytes)}</Td>
                      <Td right mono>{fmtBytes(c.outBytes)}</Td>
                      <Td right mono>{c.uptime}</Td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      <div className="flex items-center gap-2 pb-2 text-[11px] text-faint">
        <span>Monitoring</span>
        <span className="font-mono text-muted">{url}</span>
        {!isCustom && (
          <button type="button" onClick={() => setView("connections")} className="text-accent hover:underline">
            set in Connections
          </button>
        )}
      </div>
    </div>
  );
}

/** JetStream quotas and which newer server features this connection can use. */
function Capabilities(props: { connId: string; version?: string; jetstream: boolean }): JSX.Element {
  const account = useJsAccount(props.connId);
  const a = account.data;
  const caps = serverCaps(props.version, a?.apiLevel);
  const features = Object.keys(FEATURES) as Feature[];
  const count = (n: number): string => n.toLocaleString();

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel className="space-y-3 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <SectionLabel>JetStream account</SectionLabel>
          {a && (
            <span className="font-mono text-[11px] text-muted">
              API level {a.apiLevel}
              {a.domain && ` · domain ${a.domain}`}
            </span>
          )}
        </div>
        {!props.jetstream ? (
          <p className="text-xs text-muted">JetStream isn't enabled on this server.</p>
        ) : account.isError ? (
          <p className="text-xs text-warning">{errorMessage(account.error)}</p>
        ) : !a ? (
          <p className="text-xs text-faint">Loading…</p>
        ) : (
          <>
            <UsageBar label="File storage" used={a.storage} limit={a.maxStorage} fmt={fmtBytes} />
            <UsageBar label="Memory storage" used={a.memory} limit={a.maxMemory} fmt={fmtBytes} />
            <UsageBar label="Streams" used={a.streams} limit={a.maxStreams} fmt={count} />
            <UsageBar label="Consumers" used={a.consumers} limit={a.maxConsumers} fmt={count} />
            <p className="text-[11px] text-muted">
              {count(a.apiTotal)} JetStream API requests from this account
              {a.apiErrors > 0 && <span className="text-warning">, {count(a.apiErrors)} failed</span>}.
            </p>
          </>
        )}
      </Panel>

      <Panel className="p-4">
        <SectionLabel>Newer server features</SectionLabel>
        <ul className="mt-2 space-y-1.5">
          {features.map((f) => {
            const spec = FEATURES[f];
            const ok = caps.has(f);
            return (
              <li key={f} className="flex items-center gap-2 text-xs" title={spec.hint}>
                <Icon name={ok ? "check" : "x"} size={13} className={ok ? "text-positive" : "text-faint"} />
                <span className={ok ? "text-content" : "text-muted"}>{spec.label}</span>
                {!ok && <span className="ml-auto font-mono text-[11px] text-faint">needs {spec.minVersion}+</span>}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}

function Th({ children, right }: { children: React.ReactNode; right?: boolean }): JSX.Element {
  return <th className={`whitespace-nowrap px-3 py-2 font-medium ${right ? "text-right" : ""}`}>{children}</th>;
}
function Td({ children, right, mono }: { children: React.ReactNode; right?: boolean; mono?: boolean }): JSX.Element {
  return <td className={`whitespace-nowrap px-3 py-1.5 text-content ${right ? "text-right" : ""} ${mono ? "font-mono tabular-nums" : ""}`}>{children}</td>;
}
