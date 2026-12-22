import { accessFor } from "../../lib/access";
import { useState, type ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  CapabilityAccess,
  ConnectionStatus,
  IdentitySource,
  ipc,
  type CapabilityCheckDto,
  type ConnInfoDto,
  type ConnectionSummary,
  type ListStreamsResponse,
  type SessionIdentityDto,
  type SubjectPermissionDto,
} from "@bindings";
import { useActiveConnection } from "../../lib/activeConnection";
import { useMonitorUrl } from "../../lib/monitorUrl";
import { useUiStore } from "../../lib/uiStore";
import { HISTORY_WINDOW_MS, useTrafficRates, type TrafficRates } from "../../lib/useTrafficRates";
import { fmtByteRate, fmtInt } from "../../lib/monitorMetrics";
import { CHECK_LABELS, fmtExpiry, groupSubjects, isNkeyUser, shortUser, useIdentity } from "../../lib/identity";
import { PROFILES_KEY } from "../../lib/liveEvents";
import { FEATURES, serverCaps, useJsAccount, type Feature } from "../../lib/serverCaps";
import { fmtBytes } from "../jetstream/jsFormat";
import { CopyButton, UsageBar } from "../jetstream/jsUi";
import { IN_COLOR, OUT_COLOR } from "../monitoring/monitorUi";
import { explainError } from "../messaging/message";
import { explainConnectFailure } from "../connections/failureHelp";
import { displayAddress } from "../connections/profileText";
import { Badge, Button, EmptyState, statusMeta, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { InfoTip } from "../../components/InfoTip";
import { LineChart } from "../../components/Chart";
import { AccessTry } from "./AccessTry";

/** What the monitoring endpoint says about the server we're connected to. */
type Monitor =
  | { kind: "checking" }
  | { kind: "unreachable" }
  /** It answers, but as another server: its numbers aren't this server's. */
  | { kind: "other"; serverName: string }
  | { kind: "ok" }
  /** The connection's access level doesn't allow reading it. */
  | { kind: "blocked" };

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
        Connect to a NATS server to see who you are on it, what you may do, and how it's doing.
      </EmptyState>
    );
  }
  return (
    <div className="h-full overflow-auto">
      {active.status === ConnectionStatus.Connected ? <Dashboard summary={active} /> : <NotConnected summary={active} />}
    </div>
  );
}

/** The active connection isn't up: say why, instead of a blank dashboard. */
function NotConnected({ summary }: { summary: ConnectionSummary }): JSX.Element {
  const setView = useUiStore((s) => s.setView);
  const meta = statusMeta(summary.status);
  const help = summary.status === ConnectionStatus.Failed ? explainConnectFailure(summary.lastError ?? "") : null;
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-6 py-10">
      <div className="flex items-center gap-2.5">
        <h2 className="text-xl font-semibold text-content">{summary.name}</h2>
        <Badge tone={meta.tone}>{meta.label}</Badge>
      </div>
      {summary.status === ConnectionStatus.Reconnecting && (
        <p className="text-sm text-muted">
          The server stopped answering. NATS Studio keeps reconnecting in the background, and this page fills in again once it's back.
        </p>
      )}
      {summary.status === ConnectionStatus.Connecting && <p className="text-sm text-muted">Connecting…</p>}
      {summary.status === ConnectionStatus.Disconnected && <p className="text-sm text-muted">This connection is closed.</p>}
      {help && (
        <div role="alert" className="space-y-1.5 rounded-lg border border-danger/25 bg-danger/5 p-4">
          <p className="text-sm font-medium text-content">{help.summary}</p>
          {help.hint && <p className="text-sm text-muted">{help.hint}</p>}
          {summary.lastError && <p className="break-words font-mono text-xs text-faint">{summary.lastError}</p>}
        </div>
      )}
      <Button variant="outline" icon="link" onClick={() => setView("connections")}>
        Open Connections
      </Button>
    </div>
  );
}

function Dashboard({ summary }: { summary: ConnectionSummary }): JSX.Element {
  const connId = summary.connectionId;
  const info = summary.serverInfo;
  const { activeId } = useActiveConnection();
  const currentView = useUiStore((s) => s.view);
  const editProfile = useUiStore((s) => s.editProfile);
  const openJetStream = useUiStore((s) => s.openJetStream);

  // Views stay mounted in the background, so polls run only while this is
  // the page in front: otherwise our own polling would show up as traffic.
  const isActive = currentView === "overview" && activeId === connId;

  const { url, isCustom } = useMonitorUrl();
  const { readBlocked } = accessFor(summary.authority);
  const profiles = useQuery({ queryKey: PROFILES_KEY, queryFn: () => ipc.connection.listProfiles() });
  const profile = profiles.data?.profiles.find((p) => p.id === summary.profileId);
  const identity = useIdentity(connId, true);
  const account = useJsAccount(connId);
  // A JetStream API request on our own connection: slow enough not to read
  // as traffic on the chart, quick enough to show new streams.
  const streams = useQuery({
    queryKey: ["streams", connId],
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    refetchInterval: 15_000,
    enabled: isActive && info?.jetstream === true,
  });
  const varz = useQuery({
    queryKey: ["monitor", "varz", url, connId],
    queryFn: () => ipc.monitor.varz({ connectionId: connId, baseUrl: url }),
    refetchInterval: 1000,
    enabled: isActive && !readBlocked,
  });
  // Figures fetched before the level changed are dropped with it.
  const v = readBlocked ? undefined : varz.data;
  const monitor: Monitor = readBlocked
    ? { kind: "blocked" }
    : varz.isError
    ? { kind: "unreachable" }
    : !v
      ? { kind: "checking" }
      : info && v.serverName !== info.serverName
        ? { kind: "other", serverName: v.serverName }
        : { kind: "ok" };
  const monitorOk = monitor.kind === "ok";
  const connz = useQuery({
    queryKey: ["monitor", "connz", url, connId],
    queryFn: () => ipc.monitor.connz({ connectionId: connId, baseUrl: url }),
    refetchInterval: 1000,
    enabled: isActive && monitorOk,
  });
  // Another server's counters must never be drawn as this one's.
  const traffic = useTrafficRates(monitorOk ? v : undefined, monitorOk ? connz.data : undefined);
  const conns = monitorOk ? (connz.data?.connections ?? []) : [];
  const me = info?.clientId != null ? conns.find((c) => c.cid === info.clientId) : undefined;

  const [refreshing, setRefreshing] = useState(false);
  const refresh = (): void => {
    setRefreshing(true);
    void Promise.allSettled([identity.refetch(), account.refetch(), streams.refetch(), varz.refetch(), connz.refetch()]).finally(() =>
      setRefreshing(false),
    );
  };
  const setMonitorUrl = (): void => editProfile({ id: summary.profileId, field: "monitorUrl" });
  const address = profile?.servers[0];
  const more = (profile?.servers.length ?? 1) - 1;

  return (
    <div className="mx-auto max-w-[1400px] space-y-8 px-6 py-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-3">
          <div className="flex items-center gap-2.5">
            <h2 className="truncate text-xl font-semibold text-content">{summary.name}</h2>
            <Badge tone="positive">Connected</Badge>
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            {address && (
              <HeaderFact label="Address">
                {displayAddress(address)}
                {more > 0 && <span className="text-faint"> +{more}</span>}
              </HeaderFact>
            )}
            {info && <HeaderFact label="Server">{info.serverName}</HeaderFact>}
            {info?.cluster && <HeaderFact label="Cluster">{info.cluster}</HeaderFact>}
            {info && <HeaderFact label="NATS version">{info.version}</HeaderFact>}
            {info?.clientId != null && (
              <HeaderFact label="Client ID" tip="The server's number for this connection (cid): find it in the server log and in /connz.">
                {info.clientId}
              </HeaderFact>
            )}
            {me?.rtt && (
              <HeaderFact label="Round trip" tip="Measured by the server for this connection (/connz rtt).">
                {me.rtt}
              </HeaderFact>
            )}
          </dl>
        </div>
        <Button variant="outline" size="sm" icon="replay" iconClassName={refreshing ? "animate-spin" : undefined} onClick={refresh} disabled={refreshing}>
          Refresh
        </Button>
      </header>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <IdentityPanel connId={connId} identity={identity.data} loading={identity.isLoading} error={identity.error} />
        <section className="space-y-4">
          <h3 className="text-sm font-semibold text-content">Health</h3>
          <ul className="space-y-4">
            <HealthItem tone="ok" title="Connected">
              {me ? `For ${me.uptime}.` : undefined}
            </HealthItem>
            {!info?.jetstream ? (
              <HealthItem tone="info" title="No JetStream on this server">
                Streams, key-value and object stores need a server started with JetStream.
              </HealthItem>
            ) : account.isError ? (
              <HealthItem tone="warn" title="JetStream account info refused">
                {explainError(account.error).summary}
              </HealthItem>
            ) : (
              <HealthItem tone="ok" title="JetStream available">
                {account.data && (
                  <>
                    API level <Lit>{account.data.apiLevel}</Lit>
                    {account.data.domain && (
                      <>
                        , domain <Lit>{account.data.domain}</Lit>
                      </>
                    )}
                  </>
                )}
              </HealthItem>
            )}
            <MonitorHealth monitor={monitor} url={url} isCustom={isCustom} serverName={info?.serverName} onSetUrl={setMonitorUrl} />
            {monitorOk && v && (
              <HealthItem
                tone={v.slowConsumers > 0 ? "warn" : "ok"}
                title={v.slowConsumers > 0 ? `${fmtInt(v.slowConsumers)} slow consumer events` : "No slow consumers"}
              >
                {v.slowConsumers > 0 && "Since the server started, a subscriber fell behind and the server dropped its messages."}
              </HealthItem>
            )}
          </ul>
        </section>
      </div>

      <JetStreamSection
        jetstream={info?.jetstream ?? false}
        account={account}
        streams={streams}
        onOpenStream={(name) => openJetStream({ view: "streams", stream: name })}
      />

      <Section
        title="Server activity"
        aside={
          monitorOk && (
            <span className="text-xs text-faint">
              from <Lit>{url}</Lit>, every second
            </span>
          )
        }
      >
        {monitorOk && v ? (
          <>
            <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <TrafficChart traffic={traffic} />
              <dl className="grid grid-cols-2 content-start gap-6 lg:grid-cols-1">
                <Stat
                  label="Connections"
                  tip="Client connections open on the server now (/varz connections), across all accounts. Cluster routes and leaf nodes are not counted."
                  value={fmtInt(v.connections)}
                  sub={`${fmtInt(v.totalConnections)} accepted since start`}
                />
                <Stat
                  label="Subscriptions"
                  tip="All subscriptions on the server across every account (/varz subscriptions), including internal ones for the system account, JetStream and service imports. The client-held part is summed from /connz."
                  value={fmtInt(v.subscriptions)}
                  sub={connz.data ? `${fmtInt(conns.reduce((a, c) => a + c.subscriptions, 0))} held by clients, rest server-internal` : undefined}
                />
              </dl>
            </div>
            <ClientsTable conns={conns} total={connz.data?.total ?? conns.length} myCid={info?.clientId} />
          </>
        ) : (
          <p className="text-sm text-muted">
            {monitor.kind === "blocked"
              ? "Monitoring is off: this connection is write-only."
              : monitor.kind === "checking"
                ? "Reading the monitoring endpoint…"
              : "Traffic, connections and clients appear here once this server's monitoring endpoint answers. See Health above."}
          </p>
        )}
      </Section>

      <FeaturesSection version={info?.version} apiLevel={account.data?.apiLevel} />
    </div>
  );
}

// --- identity -------------------------------------------------------------------

function IdentityPanel(props: { connId: string; identity?: SessionIdentityDto; loading: boolean; error: unknown }): JSX.Element {
  const me = props.identity;
  return (
    <section aria-label="Who you are" className="rounded-xl border border-border bg-surface p-5 shadow-panel">
      {props.loading ? (
        <p className="text-sm text-faint">Asking the server who you are…</p>
      ) : props.error || !me || me.source === IdentitySource.Unknown ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-content">The server didn't say who you are.</p>
          <p className="text-sm text-muted">{props.error ? explainError(props.error).summary : (me?.reason ?? "")}</p>
          <p className="text-xs text-faint">
            Permissions can't be shown. An operation the server refuses still names the subject it refused.
          </p>
        </div>
      ) : (
        <Identity me={me} />
      )}
      {!props.loading && (
        <div className="mt-5">
          <AccessTry key={props.connId} connId={props.connId} me={props.error ? undefined : me} />
        </div>
      )}
    </section>
  );
}

function Identity({ me }: { me: SessionIdentityDto }): JSX.Element {
  const user = me.user ?? "";
  const nkey = isNkeyUser(user);
  const unrestricted = !me.publish && !me.subscribe;
  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-muted">Logged in as</p>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="font-mono text-3xl font-semibold tracking-tight text-content" title={nkey ? user : undefined}>
            {user ? shortUser(user) : "anonymous"}
          </span>
          {nkey && <CopyButton text={user} label="Copy the NKey public key" />}
          {me.account && (
            <span className="text-sm text-muted">
              in account <Lit>{me.account}</Lit>
            </span>
          )}
        </div>
        {(me.expiresInSecs != null || me.allowResponses) && (
          <p className="mt-1.5 text-xs text-muted">
            {me.expiresInSecs != null && <>These credentials expire in {fmtExpiry(me.expiresInSecs)}. </>}
            {me.allowResponses && "May answer requests it receives (allow_responses)."}
          </p>
        )}
      </div>

      {unrestricted ? (
        <p className="text-sm text-content">
          No limits: this login may publish and subscribe to <Chip tone="any">any subject</Chip>
        </p>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2">
          <Permission title="May publish to" perm={me.publish} />
          <Permission title="May subscribe to" perm={me.subscribe} />
        </div>
      )}

      {me.checks.length > 0 && (
        <div className="space-y-2.5 border-t border-border pt-4">
          <h4 className="text-xs font-medium text-muted">With these permissions you can</h4>
          <Checks checks={me.checks} />
        </div>
      )}
    </div>
  );
}

function Permission({ title, perm }: { title: string; perm?: SubjectPermissionDto }): JSX.Element {
  const groups = perm?.allow ? groupSubjects(perm.allow) : null;
  const hidden = groups ? groups.jetstreamApi.length + groups.other.length : 0;
  const hiddenText = groups
    ? [groups.jetstreamApi.length > 0 && `${groups.jetstreamApi.length} JetStream API`, groups.other.length > 0 && `${groups.other.length} internal`]
        .filter(Boolean)
        .join(" and ")
    : "";
  return (
    <div className="min-w-0 space-y-2">
      <h4 className="text-xs font-medium text-muted">{title}</h4>
      <div className="flex flex-wrap gap-1.5">
        {!groups ? (
          <Chip tone="any">any subject</Chip>
        ) : groups.app.length > 0 ? (
          groups.app.map((s) => <Chip key={s}>{s}</Chip>)
        ) : hidden === 0 ? (
          <span className="text-sm text-muted">nothing</span>
        ) : (
          <span className="text-sm text-muted">no application subjects</span>
        )}
      </div>
      {groups && hidden > 0 && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted hover:text-content [&::-webkit-details-marker]:hidden">
            <Icon name="chevron-right" size={12} className="transition-transform group-open:rotate-90" />
            and {hiddenText} subject{hidden === 1 ? "" : "s"}
          </summary>
          <div className="mt-2 space-y-2 pl-4">
            {groups.jetstreamApi.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 font-mono text-[11px] text-faint">$JS.API.</span>
                {groups.jetstreamApi.map((s) => (
                  <Chip key={s} faint title={`$JS.API.${s}`}>
                    {s}
                  </Chip>
                ))}
              </div>
            )}
            {groups.other.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {groups.other.map((s) => (
                  <Chip key={s} faint>
                    {s}
                  </Chip>
                ))}
              </div>
            )}
          </div>
        </details>
      )}
      {perm && perm.deny.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">except</span>
          {perm.deny.map((s) => (
            <Chip key={s} tone="deny">
              {s}
            </Chip>
          ))}
        </div>
      )}
    </div>
  );
}

const CHECK_ORDER = Object.keys(CHECK_LABELS);

function Checks({ checks }: { checks: CapabilityCheckDto[] }): JSX.Element {
  const sorted = [...checks].sort((a, b) => CHECK_ORDER.indexOf(a.id) - CHECK_ORDER.indexOf(b.id));
  return (
    <ul className="grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
      {sorted.map((c) => {
        const verb = c.id === "replies" ? "subscribe" : "publish";
        return (
          <li key={c.id} className="flex items-start gap-2 text-sm">
            <AccessMark access={c.access} />
            <span className="min-w-0">
              <span className={c.access === CapabilityAccess.No ? "text-muted" : "text-content"}>{CHECK_LABELS[c.id] ?? c.id}</span>
              {c.access === CapabilityAccess.Partial && (
                <span className="block text-xs text-muted">
                  for some names only, under <Lit small>{c.subject}</Lit>
                </span>
              )}
              {c.access === CapabilityAccess.No && (
                <span className="block break-words text-xs text-faint">
                  needs {verb} on <Lit small>{c.subject}</Lit>
                  {c.id === "replies" && ": without it requests and JetStream calls get no answer"}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function AccessMark({ access }: { access: CapabilityAccess }): JSX.Element {
  const label = access === CapabilityAccess.Yes ? "allowed" : access === CapabilityAccess.Partial ? "partly allowed" : "not allowed";
  return (
    <span className="mt-0.5 shrink-0">
      <span className="sr-only">{label}: </span>
      {access === CapabilityAccess.Yes ? (
        <Icon name="check" size={16} className="text-positive" />
      ) : access === CapabilityAccess.Partial ? (
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="text-warning">
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M8 2.5 a5.5 5.5 0 0 1 0 11 z" fill="currentColor" />
        </svg>
      ) : (
        <Icon name="x" size={16} className="text-faint" />
      )}
    </span>
  );
}

function Chip({ children, tone, faint, title }: { children: ReactNode; tone?: "any" | "deny"; faint?: boolean; title?: string }): JSX.Element {
  return (
    <code
      title={title}
      className={cx(
        "inline-block rounded-md border px-1.5 py-0.5 font-mono text-xs",
        tone === "any"
          ? "border-positive/25 bg-positive/10 text-positive"
          : tone === "deny"
            ? "border-danger/25 bg-danger/10 text-danger"
            : faint
              ? "border-transparent bg-surface-2 text-muted"
              : "border-border bg-surface-2 text-content",
      )}
    >
      {children}
    </code>
  );
}

// --- health ---------------------------------------------------------------------

function MonitorHealth(props: {
  monitor: Monitor;
  url: string;
  isCustom: boolean;
  serverName?: string;
  onSetUrl: () => void;
}): JSX.Element {
  const action = (
    <Button size="sm" variant="outline" icon="pencil" onClick={props.onSetUrl}>
      Set monitoring URL
    </Button>
  );
  switch (props.monitor.kind) {
    case "blocked":
      return (
        <HealthItem tone="info" title="Monitoring is off">
          This connection is write-only, so the server's figures aren't read.
        </HealthItem>
      );
    case "checking":
      return (
        <HealthItem tone="info" title="Checking the monitoring endpoint">
          <Lit>{props.url}</Lit>
        </HealthItem>
      );
    case "unreachable":
      return (
        <HealthItem tone="warn" title="Monitoring endpoint not reachable" action={action}>
          Nothing answered at <Lit>{props.url}</Lit>.{" "}
          {props.isCustom
            ? "Check the URL in the profile."
            : "That URL is a guess: the server's host with port 8222. Set the right one, or start the server with -m 8222."}
        </HealthItem>
      );
    case "other":
      return (
        <HealthItem tone="warn" title="Monitoring shows another server" action={action}>
          <Lit>{props.url}</Lit> answers as <Lit>{props.monitor.serverName}</Lit>, but this connection is on <Lit>{props.serverName ?? "?"}</Lit>.
          Its numbers are hidden so they aren't taken for this server's.
        </HealthItem>
      );
    default:
      return (
        <HealthItem tone="ok" title="Monitoring reachable">
          <Lit>{props.url}</Lit>
        </HealthItem>
      );
  }
}

function HealthItem(props: { tone: "ok" | "warn" | "info"; title: string; children?: ReactNode; action?: ReactNode }): JSX.Element {
  const icon = props.tone === "ok" ? "check" : props.tone === "warn" ? "alert" : "info";
  const color = props.tone === "ok" ? "text-positive" : props.tone === "warn" ? "text-warning" : "text-muted";
  return (
    <li className="flex gap-2.5">
      <Icon name={icon} size={16} className={cx("mt-0.5 shrink-0", color)} />
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium text-content">{props.title}</p>
        {props.children && <div className="break-words text-sm text-muted">{props.children}</div>}
        {props.action && <div className="pt-1">{props.action}</div>}
      </div>
    </li>
  );
}

// --- JetStream ------------------------------------------------------------------

function JetStreamSection(props: {
  jetstream: boolean;
  account: ReturnType<typeof useJsAccount>;
  streams: UseQueryResult<ListStreamsResponse>;
  onOpenStream: (name: string) => void;
}): JSX.Element | null {
  if (!props.jetstream) return null;
  const a = props.account.data;
  const items = props.streams.data?.streams ?? [];
  const totalBytes = items.reduce((n, s) => n + s.state.bytes, 0);
  const totalMsgs = items.reduce((n, s) => n + s.state.messages, 0);
  const top = [...items].sort((x, y) => y.state.bytes - x.state.bytes).slice(0, 6);
  const widest = Math.max(1, ...top.map((s) => s.state.bytes));
  const count = (n: number): string => n.toLocaleString();

  return (
    <Section title="JetStream">
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="max-w-md space-y-3">
          <h4 className="text-xs font-medium text-muted">This account's usage and limits</h4>
          {props.account.isError ? (
            <p className="text-sm text-warning">{explainError(props.account.error).summary}</p>
          ) : !a ? (
            <p className="text-sm text-faint">Loading…</p>
          ) : (
            <>
              <UsageBar label="File storage" used={a.storage} limit={a.maxStorage} fmt={fmtBytes} />
              <UsageBar label="Memory storage" used={a.memory} limit={a.maxMemory} fmt={fmtBytes} />
              <UsageBar label="Streams" used={a.streams} limit={a.maxStreams} fmt={count} />
              <UsageBar label="Consumers" used={a.consumers} limit={a.maxConsumers} fmt={count} />
              <p className="text-xs text-muted">
                {count(a.apiTotal)} JetStream API requests from this account
                {a.apiErrors > 0 && <span className="text-warning">, {count(a.apiErrors)} failed</span>}.
              </p>
            </>
          )}
        </div>
        <div className="space-y-3">
          <h4 className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted">
            <span>Largest streams</span>
            {props.streams.data && (
              <span className="font-normal">
                {fmtBytes(totalBytes)} in {fmtInt(totalMsgs)} messages, {items.length} stream{items.length === 1 ? "" : "s"}
              </span>
            )}
          </h4>
          {props.streams.isError ? (
            <p className="text-sm text-warning">{explainError(props.streams.error).summary}</p>
          ) : !props.streams.data ? (
            <p className="text-sm text-faint">Loading…</p>
          ) : top.length === 0 ? (
            <p className="text-sm text-muted">No streams yet: nothing is stored.</p>
          ) : (
            <ul className="-mx-2">
              {top.map((s) => (
                <li key={s.config.name}>
                  <button
                    type="button"
                    onClick={() => props.onOpenStream(s.config.name)}
                    title={`Open ${s.config.name} in Streams`}
                    className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    <span className="w-32 shrink-0 truncate font-mono text-xs text-content">{s.config.name}</span>
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                      <span className="block h-full rounded-full bg-accent/70" style={{ width: `${(s.state.bytes / widest) * 100}%` }} />
                    </span>
                    <span className="w-16 shrink-0 text-right font-mono text-xs tabular-nums text-content">{fmtBytes(s.state.bytes)}</span>
                    <span className="w-24 shrink-0 text-right text-xs tabular-nums text-muted">{fmtInt(s.state.messages)} msgs</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  );
}

// --- server activity ------------------------------------------------------------

function TrafficChart({ traffic }: { traffic: TrafficRates }): JSX.Element {
  const lines = [
    { label: "in", color: IN_COLOR, values: traffic.history.map((h) => h.inBytes), current: traffic.rates ? fmtByteRate(traffic.rates.inBytes) : "—" },
    { label: "out", color: OUT_COLOR, values: traffic.history.map((h) => h.outBytes), current: traffic.rates ? fmtByteRate(traffic.rates.outBytes) : "—" },
  ];
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1 text-xs font-medium text-muted">
          Client traffic
          <InfoTip text="Bytes per second clients sent to (in) and received from (out) this server, from /varz in_client_bytes and out_client_bytes. Route, gateway and leaf node traffic between servers is excluded. One message delivered to 3 subscribers is 1x in and 3x out." />
        </span>
        <span className="flex items-center gap-4">
          {lines.map((l, i) => (
            <span key={l.label} className="flex items-center gap-1.5 text-xs">
              <svg width="14" height="6" aria-hidden className="shrink-0">
                <line x1="1" y1="3" x2="13" y2="3" stroke={l.color} strokeWidth="2" strokeLinecap="round" strokeDasharray={i > 0 ? "3 3" : undefined} />
              </svg>
              <span className="text-muted">{l.label}</span>
              <span className="font-medium tabular-nums text-content">{l.current}</span>
            </span>
          ))}
        </span>
      </div>
      {traffic.history.length > 1 ? (
        <LineChart
          series={lines.map((l, i) => ({ label: l.label, values: l.values, color: l.color, dashed: i > 0 }))}
          times={traffic.history.map((h) => h.atMs)}
          windowMs={HISTORY_WINDOW_MS}
          formatValue={fmtByteRate}
          height={140}
          area
          niceScale="binary"
          formatY={fmtBytes}
        />
      ) : (
        <div className="flex h-[140px] items-center justify-center text-xs text-faint">Collecting samples…</div>
      )}
    </div>
  );
}

function Stat({ label, tip, value, sub }: { label: string; tip: string; value: string; sub?: string }): JSX.Element {
  return (
    <div>
      <dt className="flex items-center gap-1 text-xs font-medium text-muted">
        {label}
        <InfoTip text={tip} />
      </dt>
      <dd className="mt-0.5 text-2xl font-semibold tabular-nums text-content">{value}</dd>
      {sub && <dd className="text-xs text-muted">{sub}</dd>}
    </div>
  );
}

function ClientsTable({ conns, total, myCid }: { conns: ConnInfoDto[]; total: number; myCid?: number }): JSX.Element {
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-medium text-muted">
        Clients on this server ({fmtInt(total)}
        {total > conns.length ? `, first ${fmtInt(conns.length)} shown` : ""})
      </h4>
      {conns.length === 0 ? (
        <p className="text-sm text-muted">No client connections reported.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-muted">
              <tr>
                <Th>CID</Th>
                <Th>Name</Th>
                <Th>Address</Th>
                <Th>Library</Th>
                <Th right>Subs</Th>
                <Th right>Msgs in</Th>
                <Th right>Msgs out</Th>
                <Th right>Bytes in</Th>
                <Th right>Bytes out</Th>
                <Th right>Round trip</Th>
                <Th right>Uptime</Th>
              </tr>
            </thead>
            <tbody>
              {conns.map((c) => {
                const mine = myCid != null && c.cid === myCid;
                return (
                  <tr key={c.cid} className={cx("border-b border-border/50 last:border-0", mine ? "bg-accent/5" : "hover:bg-surface-2/50")}>
                    <Td mono>{c.cid}</Td>
                    <Td>
                      <span className="flex items-center gap-1.5">
                        {c.name || <span className="text-faint">—</span>}
                        {mine && <Badge tone="accent">You</Badge>}
                      </span>
                    </Td>
                    <Td mono>
                      {c.ip}:{c.port}
                    </Td>
                    <Td>{c.lang ? `${c.lang}${c.version ? ` ${c.version}` : ""}` : <span className="text-faint">—</span>}</Td>
                    <Td right mono>
                      {fmtInt(c.subscriptions)}
                    </Td>
                    <Td right mono>
                      {fmtInt(c.inMsgs)}
                    </Td>
                    <Td right mono>
                      {fmtInt(c.outMsgs)}
                    </Td>
                    <Td right mono>
                      {fmtBytes(c.inBytes)}
                    </Td>
                    <Td right mono>
                      {fmtBytes(c.outBytes)}
                    </Td>
                    <Td right mono>
                      {c.rtt ?? "—"}
                    </Td>
                    <Td right mono>
                      {c.uptime}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// --- features -------------------------------------------------------------------

function FeaturesSection({ version, apiLevel }: { version?: string; apiLevel?: number }): JSX.Element {
  const caps = serverCaps(version, apiLevel);
  const features = Object.keys(FEATURES) as Feature[];
  const missing = features.filter((f) => !caps.has(f));
  return (
    <Section
      title="Newer server features"
      aside={
        <span className="text-xs text-muted">
          {missing.length === 0 ? `All ${features.length} available on ${version ?? "this server"}` : `${features.length - missing.length} of ${features.length} available`}
        </span>
      }
    >
      <ul className="flex flex-wrap gap-x-6 gap-y-2">
        {features.map((f) => {
          const spec = FEATURES[f];
          const ok = caps.has(f);
          return (
            <li key={f} className="flex items-center gap-1.5 text-sm" title={spec.hint}>
              <Icon name={ok ? "check" : "x"} size={14} className={ok ? "text-positive" : "text-faint"} />
              <span className={ok ? "text-content" : "text-muted"}>{spec.label}</span>
              {!ok && <span className="font-mono text-xs text-faint">needs {spec.minVersion}+</span>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

// --- layout bits ----------------------------------------------------------------

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section className="space-y-4 border-t border-border pt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-content">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function HeaderFact({ label, tip, children }: { label: string; tip?: string; children: ReactNode }): JSX.Element {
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

/** A literal the user may type or search for: a subject, user, address, version. */
function Lit({ children, small }: { children: ReactNode; small?: boolean }): JSX.Element {
  return <span className={cx("font-mono text-content", small ? "text-[11px]" : "text-[0.8125rem]")}>{children}</span>;
}

function Th({ children, right }: { children: ReactNode; right?: boolean }): JSX.Element {
  return <th className={cx("whitespace-nowrap px-3 py-2 font-medium", right && "text-right")}>{children}</th>;
}

function Td({ children, right, mono }: { children: ReactNode; right?: boolean; mono?: boolean }): JSX.Element {
  return <td className={cx("whitespace-nowrap px-3 py-1.5 text-content", right && "text-right", mono && "font-mono tabular-nums")}>{children}</td>;
}
