import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ConnectionStatus,
  ipc,
  type ConnectionAuth,
  type ConnectionProfile,
  type ConnectionProfileInput,
  type ConnectionSummary,
  type TlsConfig,
} from "@bindings";
import { CONNECTIONS_KEY, PROFILES_KEY } from "../../lib/liveEvents";
import { SplitPane } from "../../components/SplitPane";
import { useActiveConnection } from "../../lib/activeConnection";
import { Badge, Button, EmptyState, Panel, SectionLabel, StatusDot, statusMeta, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { InfoTip, TipLabel } from "../../components/InfoTip";
import { Select } from "../../components/Select";
import { useConfirm } from "../../components/ConfirmDialog";
import { errorMessage } from "../messaging/message";

type AuthKind = ConnectionAuth["kind"];

/** Global connection management: profiles (left) and live connections (right). */
export function ConnectionsView(): JSX.Element {
  return (
    <SplitPane id="connections" className="h-full" initial={32} min={22} max={60}>
      <ProfilesPanel />
      <ConnectionsPanel />
    </SplitPane>
  );
}

function ProfilesPanel(): JSX.Element {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const profiles = useQuery({ queryKey: PROFILES_KEY, queryFn: () => ipc.connection.listProfiles() });
  const [editingId, setEditingId] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (input: ConnectionProfileInput) => ipc.connection.createProfile(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: PROFILES_KEY }),
  });
  const update = useMutation({
    mutationFn: (profile: ConnectionProfile) => ipc.connection.updateProfile(profile),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PROFILES_KEY });
      setEditingId(null);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => ipc.connection.deleteProfile(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: PROFILES_KEY }),
  });
  const connect = useMutation({
    mutationFn: (profileId: string) => ipc.connection.connect(profileId),
    onSettled: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
  });

  return (
    <section className="flex min-h-0 flex-col bg-surface">
      <div className="flex items-center justify-between px-4 pt-4">
        <SectionLabel>Connection profiles</SectionLabel>
        <Button
          size="sm"
          variant="outline"
          icon="replay"
          iconClassName={profiles.isFetching ? "animate-spin" : undefined}
          onClick={() => void profiles.refetch()}
          disabled={profiles.isFetching}
        >
          {profiles.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-4">
        {profiles.data?.profiles.length === 0 && (
          <p className="text-xs text-muted">No profiles yet — create one below.</p>
        )}
        {profiles.data?.profiles.map((p) =>
          editingId === p.id ? (
            <Panel key={p.id} className="p-3">
              <ProfileForm
                initial={p}
                existing={profiles.data?.profiles ?? []}
                pending={update.isPending}
                error={update.isError ? errorMessage(update.error) : null}
                submitLabel="Save changes"
                onCancel={() => setEditingId(null)}
                onSubmit={(input) => update.mutate({ id: p.id, ...input })}
              />
            </Panel>
          ) : (
            <Panel key={p.id} className="p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-content">{p.name}</div>
                  <div className="truncate font-mono text-xs text-muted">{p.servers.join(", ")}</div>
                  {p.monitorUrl && <div className="truncate font-mono text-[11px] text-faint">monitor: {p.monitorUrl}</div>}
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button size="sm" icon="link" onClick={() => connect.mutate(p.id)} disabled={connect.isPending}>
                    Connect
                  </Button>
                  <Button size="sm" variant="ghost" icon="pencil" onClick={() => setEditingId(p.id)} aria-label="Edit profile" />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="trash"
                    onClick={() => {
                      void confirm({
                        title: `Delete connection profile "${p.name}"?`,
                        description: "This cannot be undone.",
                        consequences: [
                          `Its saved servers (${p.servers.join(", ")}) and any stored credentials will be removed.`,
                          "You'll need to re-enter its details to connect to it again.",
                        ],
                        confirmLabel: "Delete profile",
                        confirmIcon: "trash",
                      }).then((ok) => {
                        if (ok) remove.mutate(p.id);
                      });
                    }}
                    aria-label="Delete profile"
                  />
                </div>
              </div>
            </Panel>
          ),
        )}
        {connect.isError && <p className="text-xs text-danger">{errorMessage(connect.error)}</p>}
      </div>
      <div className="border-t border-border p-4">
        <SectionLabel>New profile</SectionLabel>
        <div className="mt-2">
          <ProfileForm
            existing={profiles.data?.profiles ?? []}
            pending={create.isPending}
            error={create.isError ? errorMessage(create.error) : null}
            submitLabel="Create profile"
            onSubmit={(input) => create.mutate(input)}
          />
        </div>
      </div>
    </section>
  );
}

/** Create/edit form for a connection profile. Pass `initial` to edit an
 * existing profile in place (used for both the "New profile" form and the
 * inline "Edit" action on a profile card) — this is also where the
 * Monitoring URL lives, so it's set once per connection instead of being
 * retyped in every view that needs it (Overview, Metrics, …). */
/** Normalize a server URL for duplicate detection — trim, lowercase, and drop
 *  a trailing slash so `nats://Host:4222/` and `nats://host:4222` match. */
function normalizeServerUrl(s: string): string {
  return s.trim().toLowerCase().replace(/\/+$/, "");
}

export function ProfileForm(props: {
  initial?: ConnectionProfile;
  existing: ConnectionProfile[];
  pending: boolean;
  error: string | null;
  submitLabel: string;
  onCancel?: () => void;
  onSubmit: (input: ConnectionProfileInput) => void;
}): JSX.Element {
  const init = props.initial;
  // Every auth kind the backend supports is editable here: falling back to "none"
  // for an unknown kind would silently wipe a profile's auth on save.
  const initAuthKind: AuthKind = init?.auth.kind ?? "none";
  const [name, setName] = useState(init?.name ?? "Local");
  const [server, setServer] = useState(init?.servers[0] ?? "nats://127.0.0.1:4222");
  const [monitorUrl, setMonitorUrl] = useState(init?.monitorUrl ?? "");
  const [inboxPrefix, setInboxPrefix] = useState(init?.options.inboxPrefix ?? "");
  const [authKind, setAuthKind] = useState<AuthKind>(initAuthKind);
  const [username, setUsername] = useState(init?.auth.kind === "userPassword" ? init.auth.data.username : "");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [credsPath, setCredsPath] = useState(init?.auth.kind === "creds" ? init.auth.data.credsPath : "");
  const [jwt, setJwt] = useState(init?.auth.kind === "jwt" ? init.auth.data.jwt : "");
  // Shared by the "nKey" and "jwt" kinds; secrets are never sent back on read.
  const [seed, setSeed] = useState("");
  const [tlsEnabled, setTlsEnabled] = useState(init?.tls?.enabled ?? false);
  const [caCertPath, setCaCertPath] = useState(init?.tls?.caCertPath ?? "");
  const [clientCertPath, setClientCertPath] = useState(init?.tls?.clientCertPath ?? "");
  const [clientKeyPath, setClientKeyPath] = useState(init?.tls?.clientKeyPath ?? "");
  const [insecureSkipVerify, setInsecureSkipVerify] = useState(init?.tls?.insecureSkipVerify ?? false);
  const [sni, setSni] = useState(init?.tls?.sni ?? "");

  // Flag (don't block — different creds/roles against the same server is a
  // legitimate setup) when this server URL matches another saved profile.
  const duplicate = props.existing.find(
    (p) => p.id !== init?.id && normalizeServerUrl(p.servers[0] ?? "") === normalizeServerUrl(server),
  );

  const buildAuth = (): ConnectionAuth => {
    if (authKind === "userPassword") return { kind: "userPassword", data: { username, password: password || undefined } };
    if (authKind === "token") return { kind: "token", data: { token: token || undefined } };
    if (authKind === "creds") return { kind: "creds", data: { credsPath: credsPath.trim() } };
    if (authKind === "nKey") return { kind: "nKey", data: { seed: seed.trim() || undefined } };
    if (authKind === "jwt") return { kind: "jwt", data: { jwt: jwt.trim(), seed: seed.trim() || undefined } };
    return { kind: "none" };
  };

  // A seed may be left blank only when editing a profile that already has one
  // stored in the keychain for this same auth kind; otherwise connect would fail
  // with a missing-secret error.
  const hasStoredSeed = init?.auth.kind === authKind;
  const authIncomplete =
    (authKind === "creds" && credsPath.trim() === "") ||
    (authKind === "jwt" && jwt.trim() === "") ||
    ((authKind === "nKey" || authKind === "jwt") && seed.trim() === "" && !hasStoredSeed);

  const inboxError = inboxPrefixError(inboxPrefix);

  const buildTls = (): TlsConfig | undefined => {
    if (!tlsEnabled) return undefined;
    return {
      enabled: true,
      caCertPath: caCertPath.trim() || undefined,
      clientCertPath: clientCertPath.trim() || undefined,
      clientKeyPath: clientKeyPath.trim() || undefined,
      insecureSkipVerify,
      sni: sni.trim() || undefined,
    };
  };

  const submit = (): void => {
    props.onSubmit({
      name,
      servers: [server],
      auth: buildAuth(),
      tls: buildTls(),
      monitorUrl: monitorUrl.trim() || undefined,
      options: {
        ...(init?.options ?? { reconnectDelayMs: 2000, connectTimeoutMs: 5000, pingIntervalMs: 30000, noEcho: false }),
        inboxPrefix: inboxPrefix.trim() || undefined,
      },
    });
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="space-y-2"
    >
      <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
      <input className="field font-mono" value={server} onChange={(e) => setServer(e.target.value)} placeholder="nats://host:4222" />
      {duplicate && (
        <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-[11px] text-content">
          <span className="font-medium">Heads up:</span> profile "{duplicate.name}" already points at {server.trim()}.
          That's fine if intentional (e.g. separate credentials for the same server) — just flagging it in case it
          isn't.
        </p>
      )}
      <div className="space-y-1">
        <TipLabel tip="HTTP monitoring endpoint for this server (varz/connz). Leave blank to auto-derive http://<host>:8222 from the server URL above.">
          Monitoring URL (optional)
        </TipLabel>
        <input
          className="field font-mono"
          value={monitorUrl}
          onChange={(e) => setMonitorUrl(e.target.value)}
          placeholder="http://host:8222 (auto)"
        />
      </div>
      <div className="space-y-1">
        <TipLabel tip="Reply subjects for requests start with this (default _INBOX). Set it when the user may only subscribe under a team prefix such as _INBOX_team; otherwise no reply can reach it and every request and JetStream call is refused.">
          Inbox prefix (optional)
        </TipLabel>
        <input
          className="field font-mono"
          value={inboxPrefix}
          onChange={(e) => setInboxPrefix(e.target.value)}
          placeholder="_INBOX"
          aria-invalid={inboxError !== null}
        />
        {inboxError && <p className="text-[11px] text-danger">{inboxError}</p>}
      </div>
      <Select
        value={authKind}
        onChange={(v) => setAuthKind(v as AuthKind)}
        options={[
          { value: "none", label: "No auth" },
          { value: "userPassword", label: "Username / password" },
          { value: "token", label: "Token" },
          { value: "creds", label: "Credentials file (.creds)" },
          { value: "jwt", label: "JWT + NKey seed" },
          { value: "nKey", label: "NKey seed" },
        ]}
      />
      {authKind === "userPassword" && (
        <div className="grid grid-cols-2 gap-2">
          <input className="field" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" />
          <input
            className="field"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={init ? "Leave blank to keep existing" : "Password"}
          />
        </div>
      )}
      {authKind === "token" && (
        <input
          className="field"
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={init ? "Leave blank to keep existing" : "Token"}
        />
      )}
      {authKind === "creds" && (
        <PathField
          label={
            <TipLabel tip="A .creds file holding a user JWT and its NKey seed, as issued for an operator-mode (decentralized JWT) server. The file is read on every connect, so a rotated file is picked up automatically.">
              Credentials file
            </TipLabel>
          }
          value={credsPath}
          onChange={setCredsPath}
          placeholder="/path/to/user.creds"
        />
      )}
      {authKind === "jwt" && (
        <div className="space-y-1">
          <TipLabel tip="The user JWT (the part between the BEGIN/END NATS USER JWT lines of a .creds file). It is not a secret on its own and is stored with the profile.">
            User JWT
          </TipLabel>
          <textarea
            className="field min-h-[4.5rem] resize-y break-all font-mono text-[11px]"
            value={jwt}
            onChange={(e) => setJwt(e.target.value)}
            placeholder="eyJ0eXAiOiJKV1QiLCJhbGciOiJlZDI1NTE5LW5rZXkifQ…"
            spellCheck={false}
          />
        </div>
      )}
      {(authKind === "nKey" || authKind === "jwt") && (
        <div className="space-y-1">
          <TipLabel tip="The user NKey seed (starts with SU). It is stored in the OS keychain, never in the profile database, and is never shown again.">
            NKey seed
          </TipLabel>
          <input
            className="field font-mono"
            type="password"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            placeholder={hasStoredSeed ? "Leave blank to keep existing" : "SUA…"}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      )}
      <div className="space-y-2 rounded-lg border border-border p-3">
        <label className="flex items-center gap-2 text-xs font-medium text-content">
          <input type="checkbox" className="accent-accent" checked={tlsEnabled} onChange={(e) => setTlsEnabled(e.target.checked)} />
          Enable TLS
        </label>
        {tlsEnabled && (
          <div className="space-y-2">
            <PathField
              label={<TipLabel tip="PEM file of the CA that signed the server certificate. Leave blank to trust the OS root store.">CA certificate</TipLabel>}
              value={caCertPath}
              onChange={setCaCertPath}
              placeholder="ca.pem"
            />
            <PathField
              label={<TipLabel tip="Client certificate (PEM) for mutual TLS. Requires the matching key below.">Client certificate (mTLS)</TipLabel>}
              value={clientCertPath}
              onChange={setClientCertPath}
              placeholder="client-cert.pem"
            />
            <PathField
              label={<TipLabel tip="Private key (PEM) for the client certificate above.">Client key (mTLS)</TipLabel>}
              value={clientKeyPath}
              onChange={setClientKeyPath}
              placeholder="client-key.pem"
            />
            <div className="space-y-1">
              <TipLabel tip="Override the hostname used for certificate verification (SNI). Leave blank to use the host from the server URL.">SNI (optional)</TipLabel>
              <input className="field font-mono" value={sni} onChange={(e) => setSni(e.target.value)} placeholder="server.example.com" />
            </div>
            <label className="flex items-start gap-2 text-xs font-medium text-danger">
              <input type="checkbox" className="mt-0.5 accent-danger" checked={insecureSkipVerify} onChange={(e) => setInsecureSkipVerify(e.target.checked)} />
              <span className="flex items-center gap-1">
                Skip certificate verification
                <InfoTip text="DANGEROUS: disables authentication of the server certificate, exposing the connection to man-in-the-middle attacks. Use only for local dev with self-signed certs." />
              </span>
            </label>
          </div>
        )}
      </div>
      {props.error && <p className="text-xs text-danger">{props.error}</p>}
      <div className="flex gap-2">
        <Button
          type="submit"
          className="flex-1"
          icon={init ? "check" : "plus"}
          disabled={props.pending || name.trim() === "" || server.trim() === "" || authIncomplete || inboxError !== null}
        >
          {props.pending ? "Saving…" : props.submitLabel}
        </Button>
        {props.onCancel && (
          <Button type="button" variant="outline" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

/** A text input for a file path with a native "Browse" picker (tauri dialog). */
function PathField(props: {
  label: React.ReactNode;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}): JSX.Element {
  const browse = async (): Promise<void> => {
    const picked = await open({ multiple: false, directory: false });
    if (typeof picked === "string") props.onChange(picked);
  };
  return (
    <div className="space-y-1">
      {props.label}
      <div className="flex gap-2">
        <input
          className="field min-w-0 flex-1 font-mono"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.placeholder}
        />
        <Button type="button" size="sm" variant="outline" onClick={() => void browse()}>
          Browse
        </Button>
      </div>
    </div>
  );
}

function ConnectionsPanel(): JSX.Element {
  const qc = useQueryClient();
  const { activeId, setActiveId } = useActiveConnection();
  const connections = useQuery({ queryKey: CONNECTIONS_KEY, queryFn: () => ipc.connection.list() });
  const disconnect = useMutation({
    mutationFn: (connectionId: string) => ipc.connection.disconnect(connectionId),
    onSettled: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
  });

  const items = connections.data?.connections ?? [];

  return (
    <section className="flex min-h-0 flex-col">
      <div className="flex items-center justify-between px-4 pt-4">
        <SectionLabel>Active connections</SectionLabel>
        <Button
          size="sm"
          variant="outline"
          icon="replay"
          iconClassName={connections.isFetching ? "animate-spin" : undefined}
          onClick={() => void connections.refetch()}
          disabled={connections.isFetching}
        >
          {connections.isFetching ? "Refreshing…" : "Refresh"}
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-4">
        {items.length === 0 ? (
          <EmptyState icon="link" title="No active connections">
            Connect a profile from the left to open a live connection.
          </EmptyState>
        ) : (
          items.map((c) => (
            <ConnectionCard
              key={c.connectionId}
              summary={c}
              active={c.connectionId === activeId}
              onSelect={() => setActiveId(c.connectionId)}
              onDisconnect={() => disconnect.mutate(c.connectionId)}
            />
          ))
        )}
      </div>
    </section>
  );
}

function ConnectionCard(props: {
  summary: ConnectionSummary;
  active: boolean;
  onSelect: () => void;
  onDisconnect: () => void;
}): JSX.Element {
  const { summary, active } = props;
  const info = summary.serverInfo;
  const meta = statusMeta(summary.status);
  const connected = summary.status === ConnectionStatus.Connected;

  return (
    <Panel className={cx("p-4 transition-shadow", active && "ring-2 ring-accent/40")}>
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={props.onSelect} className="flex min-w-0 items-center gap-2.5 text-left">
          <StatusDot status={summary.status} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-content">{summary.name}</span>
              {active && <Badge tone="accent">Active</Badge>}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted">
              <Badge tone={meta.tone}>{meta.label}</Badge>
              {connected && summary.rttMs != null && <span>· {summary.rttMs} ms</span>}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 gap-1.5">
          {!active && connected && (
            <Button size="sm" variant="outline" onClick={props.onSelect}>
              Use
            </Button>
          )}
          <Button size="sm" variant="outline" icon="x" onClick={props.onDisconnect}>
            Disconnect
          </Button>
        </div>
      </div>
      {info && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-border/60 pt-3 text-xs">
          <Detail label="Server" value={info.serverName} />
          <Detail label="Version" value={info.version} />
          <Detail label="Max payload" value={`${Math.round(info.maxPayload / 1024)} KiB`} />
          <Detail label="JetStream">
            <Icon name={info.jetstream ? "check" : "x"} size={13} className={info.jetstream ? "text-positive" : "text-faint"} />
            {info.jetstream ? "Enabled" : "Disabled"}
          </Detail>
        </dl>
      )}
      {summary.lastError && <p className="mt-2 text-xs text-danger">{summary.lastError}</p>}
    </Panel>
  );
}

function Detail({ label, value, children }: { label: string; value?: string; children?: React.ReactNode }): JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className="flex items-center gap-1 truncate font-medium text-content">{children ?? value}</dd>
    </div>
  );
}

/** Why an inbox prefix can't be used, or null. Mirrors the server's subject
 *  rules: plain tokens, no wildcards or spaces, not a `$` system subject. */
export function inboxPrefixError(raw: string): string | null {
  const prefix = raw.trim();
  if (prefix === "") return null;
  if (/\s/.test(prefix)) return "No spaces.";
  if (/[*>]/.test(prefix)) return "No wildcards (* or >).";
  if (prefix.startsWith("$")) return "Can't start with $ (system subjects).";
  if (prefix.split(".").some((t) => t === "")) return "No empty tokens (leading, trailing or double dots).";
  return null;
}
