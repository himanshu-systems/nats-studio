import { AUTHORITY_LABEL } from "../../lib/access";
import { ENVIRONMENT_LABEL } from "../../lib/environment";
import { useEffect, useMemo, useRef, useState, type ReactNode, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { open } from "@tauri-apps/plugin-dialog";
import { ConnectionStatus, IdentitySource, NatsStudioError, ipc, type ConnectionAuth, type ConnectionProfile, type ConnectionProfileInput, type ConnectionSummary, type ListProfilesResponse, type SessionIdentityDto, type TlsConfig, UserAuthority, Environment } from "@bindings";
import { CONNECTIONS_KEY, PROFILES_KEY } from "../../lib/liveEvents";
import { SplitPane } from "../../components/SplitPane";
import { useActiveConnection } from "../../lib/activeConnection";
import { isNkeyUser, shortUser, useIdentity } from "../../lib/identity";
import { monitorBase } from "../../lib/monitorUrl";
import { useUiStore } from "../../lib/uiStore";
import { Badge, Button, IconButton, SearchInput, StatusDot, statusMeta, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { InfoTip, TipLabel } from "../../components/InfoTip";
import { Select } from "../../components/Select";
import { useConfirm } from "../../components/ConfirmDialog";
import { CopyButton, moveSelection } from "../jetstream/jsUi";
import { fmtBytes } from "../jetstream/jsFormat";
import { errorMessage } from "../messaging/message";
import { explainConnectFailure } from "./failureHelp";
import {
  displayAddress,
  isLoopbackOnly,
  loginSummary,
  natsContextCommand,
  parseServerList,
  pastedSecretIssue,
  serverListError,
  usesTls,
} from "./profileText";

type AuthKind = ConnectionAuth["kind"];

type Mode = { kind: "view" } | { kind: "new"; template?: ConnectionProfile } | { kind: "edit"; id: string; focus?: "monitorUrl" };

interface Row {
  profile: ConnectionProfile;
  /** The connection shown for the profile: the active one, else the healthiest. */
  conn?: ConnectionSummary;
  /** Every open connection made from the profile. */
  handles: ConnectionSummary[];
}

const STATUS_RANK: Record<ConnectionStatus, number> = {
  [ConnectionStatus.Connected]: 4,
  [ConnectionStatus.Reconnecting]: 3,
  [ConnectionStatus.Connecting]: 2,
  [ConnectionStatus.Failed]: 1,
  [ConnectionStatus.Disconnected]: 0,
};

/** A failed connect carries an error code; a connection that failed later only its message. */
interface Failure {
  raw: string;
  code: string | null;
}

/** Why the profile isn't connected, if something went wrong; null while it's fine or busy. */
function failureOf(conn: ConnectionSummary | undefined, connectError: unknown, connecting: boolean): Failure | null {
  if (connecting || conn?.status === ConnectionStatus.Connected || conn?.status === ConnectionStatus.Reconnecting) return null;
  if (connectError !== undefined) {
    return {
      raw: connectError instanceof Error ? connectError.message : String(connectError),
      code: connectError instanceof NatsStudioError ? connectError.code : null,
    };
  }
  return conn?.status === ConnectionStatus.Failed ? { raw: conn.lastError ?? "", code: null } : null;
}

/** Profiles that open more than this many get a search box. */
const SEARCH_FROM = 6;

/** Saved connection profiles (left) and the selected one in detail (right). */
export function ConnectionsView(): JSX.Element {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const setView = useUiStore((s) => s.setView);
  const profileToEdit = useUiStore((s) => s.profileToEdit);
  const clearProfileToEdit = useUiStore((s) => s.clearProfileToEdit);
  const { connections, activeId, setActiveId } = useActiveConnection();
  const profilesQuery = useQuery({ queryKey: PROFILES_KEY, queryFn: () => ipc.connection.listProfiles() });
  const loaded = profilesQuery.data !== undefined;
  const profiles = useMemo(() => profilesQuery.data?.profiles ?? [], [profilesQuery.data]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [query, setQuery] = useState("");
  /** The last failed connect per profile, with its error code. Cleared on the next try. */
  const [connectErrors, setConnectErrors] = useState<Record<string, unknown>>({});
  const listRef = useRef<HTMLUListElement>(null);

  const rows: Row[] = useMemo(
    () =>
      profiles.map((profile) => {
        const handles = connections.filter((c) => c.profileId === profile.id);
        const conn =
          handles.find((c) => c.connectionId === activeId) ??
          [...handles].sort((a, b) => STATUS_RANK[b.status] - STATUS_RANK[a.status])[0];
        return { profile, conn, handles };
      }),
    [profiles, connections, activeId],
  );
  // Connections whose profile was deleted while they stayed open.
  const orphans = loaded ? connections.filter((c) => !profiles.some((p) => p.id === c.profileId)) : [];

  const q = query.trim().toLowerCase();
  const visible = q
    ? rows.filter((r) =>
        [r.profile.name, ...r.profile.servers, loginSummary(r.profile.auth).who ?? ""].some((s) => s.toLowerCase().includes(q)),
      )
    : rows;

  // Start on the active connection's profile; keep the selection valid.
  useEffect(() => {
    if (profiles.length === 0) return;
    if (selectedId !== null && profiles.some((p) => p.id === selectedId)) return;
    const activeProfile = connections.find((c) => c.connectionId === activeId)?.profileId;
    const fallback = profiles.find((p) => p.id === activeProfile) ?? profiles[0];
    if (fallback) setSelectedId(fallback.id);
  }, [profiles, selectedId, connections, activeId]);

  // Another view asked for a profile's editor ("set the monitoring URL").
  useEffect(() => {
    if (!profileToEdit || !loaded) return;
    if (profiles.some((p) => p.id === profileToEdit.id)) {
      setSelectedId(profileToEdit.id);
      setMode({ kind: "edit", id: profileToEdit.id, focus: profileToEdit.field });
    }
    clearProfileToEdit();
  }, [profileToEdit, loaded, profiles, clearProfileToEdit]);

  const setProfiles = (update: (list: ConnectionProfile[]) => ConnectionProfile[]): void => {
    qc.setQueryData<ListProfilesResponse>(PROFILES_KEY, (old) => ({ ...old, profiles: update(old?.profiles ?? []) }));
    void qc.invalidateQueries({ queryKey: PROFILES_KEY });
  };
  const handlesOf = (profileId: string): string[] =>
    connections.filter((c) => c.profileId === profileId).map((c) => c.connectionId);

  const connect = useMutation({
    // `replace`: this profile's connections to close first, so a retry or a
    // reconnect doesn't leave the failed or stale one behind.
    mutationFn: async ({ profileId, replace }: { profileId: string; replace: string[] }) => {
      for (const id of replace) await ipc.connection.disconnect(id).catch(() => undefined);
      return ipc.connection.connect(profileId);
    },
    onMutate: ({ profileId }) => setConnectErrors((all) => ({ ...all, [profileId]: undefined })),
    onSuccess: (summary) => setActiveId(summary.connectionId),
    onError: (error, { profileId }) => setConnectErrors((all) => ({ ...all, [profileId]: error })),
    onSettled: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
  });
  const disconnect = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => ipc.connection.disconnect(id))),
    onSettled: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
  });
  const create = useMutation({
    mutationFn: async ({ input }: { input: ConnectionProfileInput; connectAfter: boolean }) =>
      ipc.connection.createProfile(input),
    onSuccess: (profile, { connectAfter }) => {
      setProfiles((list) => [...list, profile]);
      setSelectedId(profile.id);
      setMode({ kind: "view" });
      if (connectAfter) connect.mutate({ profileId: profile.id, replace: [] });
    },
  });
  const update = useMutation({
    mutationFn: async ({ profile }: { profile: ConnectionProfile; connectAfter: boolean }) =>
      ipc.connection.updateProfile(profile),
    onSuccess: (profile, { connectAfter }) => {
      setProfiles((list) => list.map((p) => (p.id === profile.id ? profile : p)));
      // The access level of open connections changes with the profile.
      void qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });
      // The last connect error was about the old settings.
      setConnectErrors((all) => ({ ...all, [profile.id]: undefined }));
      setMode({ kind: "view" });
      if (connectAfter) connect.mutate({ profileId: profile.id, replace: handlesOf(profile.id) });
    },
  });
  const remove = useMutation({
    mutationFn: async (profile: ConnectionProfile) => {
      for (const id of handlesOf(profile.id)) await ipc.connection.disconnect(id).catch(() => undefined);
      await ipc.connection.deleteProfile(profile.id);
    },
    onSuccess: (_, profile) => {
      setProfiles((list) => list.filter((p) => p.id !== profile.id));
      setSelectedId(null);
      setMode({ kind: "view" });
      void qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });
    },
  });

  const askDelete = (row: Row): void => {
    const openCount = row.handles.length;
    void confirm({
      title: `Delete the profile "${row.profile.name}"?`,
      description: "This can't be undone.",
      consequences: [
        ...(openCount > 0 ? [`Its open connection${openCount > 1 ? "s" : ""} will be closed.`] : []),
        "Its saved password, token or seed is removed from the OS keychain.",
      ],
      confirmLabel: "Delete profile",
      confirmIcon: "trash",
    }).then((ok) => {
      if (ok) remove.mutate(row.profile);
    });
  };

  const select = (id: string): void => {
    setSelectedId(id);
    setMode({ kind: "view" });
  };
  const onListKey = (e: React.KeyboardEvent): void => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = moveSelection(
      visible.map((r) => r.profile.id),
      selectedId,
      e.key,
    );
    if (next === null) return;
    select(next);
    listRef.current?.querySelector<HTMLButtonElement>(`[data-profile="${next}"]`)?.focus();
  };

  const selected = rows.find((r) => r.profile.id === selectedId);
  const connectingId = connect.isPending ? (connect.variables?.profileId ?? null) : null;
  const editing = mode.kind === "edit" ? rows.find((r) => r.profile.id === mode.id) : undefined;
  const focus = mode.kind === "edit" ? mode.focus : undefined;

  let detail: ReactNode;
  if (!loaded) {
    detail = profilesQuery.isError ? (
      <p className="p-6 text-sm text-danger">Couldn't load the saved profiles: {errorMessage(profilesQuery.error)}</p>
    ) : null;
  } else if (mode.kind === "new" || profiles.length === 0) {
    const template = mode.kind === "new" ? mode.template : undefined;
    detail = (
      <FormPane
        title={template ? `New connection from "${template.name}"` : profiles.length === 0 ? "Add a connection" : "New connection"}
        intro={profiles.length === 0 ? <QuickStart /> : undefined}
      >
        <ProfileForm
          key={template?.id ?? "new"}
          template={template}
          existing={profiles}
          pending={create.isPending}
          error={create.isError ? errorMessage(create.error) : null}
          submitLabel="Save"
          connectLabel="Save and connect"
          onCancel={profiles.length > 0 ? () => setMode({ kind: "view" }) : undefined}
          onSubmit={(input) => create.mutate({ input, connectAfter: false })}
          onSubmitAndConnect={(input) => create.mutate({ input, connectAfter: true })}
        />
      </FormPane>
    );
  } else if (editing) {
    // A failed attempt leaves a handle behind, with nothing to reconnect.
    const live = editing.handles.some((c) => c.status !== ConnectionStatus.Failed && c.status !== ConnectionStatus.Disconnected);
    detail = (
      <FormPane title={`Edit "${editing.profile.name}"`}>
        <ProfileForm
          key={editing.profile.id}
          initial={editing.profile}
          focus={focus}
          existing={profiles}
          pending={update.isPending}
          error={update.isError ? errorMessage(update.error) : null}
          submitLabel="Save"
          connectLabel={live ? "Save and reconnect" : "Save and connect"}
          note={live ? "Changes apply the next time it connects." : undefined}
          onCancel={() => setMode({ kind: "view" })}
          onSubmit={(input) => update.mutate({ profile: { id: editing.profile.id, ...input }, connectAfter: false })}
          onSubmitAndConnect={(input) => update.mutate({ profile: { id: editing.profile.id, ...input }, connectAfter: true })}
        />
      </FormPane>
    );
  } else if (selected) {
    const failedHandle = selected.handles.filter((c) => c.status === ConnectionStatus.Failed).map((c) => c.connectionId);
    detail = (
      <ProfileDetail
        key={selected.profile.id}
        row={selected}
        active={selected.conn !== undefined && selected.conn.connectionId === activeId}
        connectError={connectErrors[selected.profile.id]}
        connecting={connectingId === selected.profile.id}
        disconnecting={disconnect.isPending}
        onConnect={() => connect.mutate({ profileId: selected.profile.id, replace: failedHandle })}
        onDisconnect={(ids) => disconnect.mutate(ids)}
        onMakeActive={(id) => setActiveId(id)}
        onOpenOverview={() => setView("overview")}
        onEdit={() => setMode({ kind: "edit", id: selected.profile.id })}
        onDuplicate={() => setMode({ kind: "new", template: selected.profile })}
        onDelete={() => askDelete(selected)}
      />
    );
  }

  return (
    <SplitPane id="connections-list" className="h-full" initial={30} min={20} max={48} stackBelow={720}>
      <section className="flex h-full min-h-0 flex-col bg-surface" aria-label="Saved connections">
        <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
          <h2 className="text-sm font-semibold text-content">
            Connections {profiles.length > 0 && <span className="font-normal text-faint">{profiles.length}</span>}
          </h2>
          <Button size="sm" icon="plus" onClick={() => setMode({ kind: "new" })}>
            New
          </Button>
        </div>
        {profiles.length >= SEARCH_FROM && (
          <div className="px-4 pb-2">
            <SearchInput value={query} onChange={setQuery} placeholder="Filter by name, address or user" />
          </div>
        )}
        {/* relative: keeps the rows' screen-reader text inside this scroll box, or it stretches the page. */}
        <ul ref={listRef} className="relative min-h-0 flex-1 space-y-0.5 overflow-auto px-2 pb-3" onKeyDown={onListKey}>
          {visible.map((row) => (
            <ProfileRow
              key={row.profile.id}
              row={row}
              selected={mode.kind !== "new" && row.profile.id === selectedId}
              active={row.conn !== undefined && row.conn.connectionId === activeId}
              connecting={connectingId === row.profile.id}
              connectError={connectErrors[row.profile.id]}
              onSelect={() => select(row.profile.id)}
            />
          ))}
          {q !== "" && visible.length === 0 && <li className="px-3 py-2 text-xs text-muted">No profile matches "{query.trim()}".</li>}
          {orphans.length > 0 && (
            <li className="px-3 pb-1 pt-4 text-xs font-medium text-muted">Open, but the profile was deleted</li>
          )}
          {orphans.map((c) => (
            <li key={c.connectionId} className="flex items-center gap-3 rounded-lg px-3 py-2">
              <StatusDot status={c.status} />
              <span className="min-w-0 flex-1 truncate text-sm text-content">{c.name}</span>
              <Button size="sm" variant="ghost" icon="x" onClick={() => disconnect.mutate([c.connectionId])}>
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
        {remove.isError && <p className="border-t border-border px-4 py-2 text-xs text-danger">{errorMessage(remove.error)}</p>}
      </section>
      <section className="h-full min-h-0 overflow-auto bg-canvas">{detail}</section>
    </SplitPane>
  );
}

// --- list ---------------------------------------------------------------------

function ProfileRow(props: {
  row: Row;
  selected: boolean;
  active: boolean;
  connecting: boolean;
  connectError: unknown;
  onSelect: () => void;
}): JSX.Element {
  const { profile, conn } = props.row;
  const failure = failureOf(conn, props.connectError, props.connecting);
  const status = props.connecting
    ? ConnectionStatus.Connecting
    : failure
      ? ConnectionStatus.Failed
      : (conn?.status ?? ConnectionStatus.Disconnected);
  const login = loginSummary(profile.auth);
  const more = profile.servers.length - 1;

  return (
    <li>
      <button
        type="button"
        data-profile={profile.id}
        aria-current={props.selected || undefined}
        onClick={props.onSelect}
        className={cx(
          "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40",
          props.selected ? "bg-accent/10" : "hover:bg-surface-2",
        )}
      >
        <span className="mt-[5px]" title={statusMeta(status).label}>
          <StatusDot status={status} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className={cx("truncate text-sm text-content", props.selected ? "font-semibold" : "font-medium")}>{profile.name}</span>
            {props.active && <Badge tone="accent">Active</Badge>}
            <span className="sr-only">{statusMeta(status).label}</span>
            <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted">
              {profile.auth.kind !== "none" && (
                <span className="flex items-center gap-1" title={`Logs in with ${login.method}`}>
                  <Icon name={profile.auth.kind === "userPassword" ? "user" : "key"} size={12} className="text-faint" />
                  {login.who && profile.auth.kind === "userPassword" ? <span className="font-mono">{login.who}</span> : login.method}
                </span>
              )}
              {usesTls(profile) && (
                <span className="text-faint" title="Encrypted with TLS">
                  <Icon name="lock" size={12} />
                </span>
              )}
            </span>
          </span>
          <span className="mt-0.5 block truncate font-mono text-xs text-muted" title={profile.servers.join(", ")}>
            {displayAddress(profile.servers[0] ?? "")}
            {more > 0 && <span className="text-faint"> +{more} more</span>}
          </span>
          {failure && <span className="mt-1 block truncate text-xs text-danger">{explainConnectFailure(failure.raw, failure.code).summary}</span>}
          {status === ConnectionStatus.Reconnecting && <span className="mt-1 block text-xs text-warning">Reconnecting…</span>}
        </span>
      </button>
    </li>
  );
}

// --- detail -------------------------------------------------------------------

function ProfileDetail(props: {
  row: Row;
  active: boolean;
  connectError: unknown;
  connecting: boolean;
  disconnecting: boolean;
  onConnect: () => void;
  onDisconnect: (ids: string[]) => void;
  onMakeActive: (connectionId: string) => void;
  onOpenOverview: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}): JSX.Element {
  const { profile, conn, handles } = props.row;
  const status = props.connecting ? ConnectionStatus.Connecting : (conn?.status ?? ConnectionStatus.Disconnected);
  const connected = status === ConnectionStatus.Connected;
  const identity = useIdentity(conn?.connectionId, connected);

  const failure = failureOf(conn, props.connectError, props.connecting);
  const help = failure ? explainConnectFailure(failure.raw, failure.code) : null;

  const sentence = connected
    ? props.active
      ? "Connected. This is the active connection: every view works on it."
      : "Connected, but not active. Make it active to work with it."
    : status === ConnectionStatus.Connecting
      ? "Connecting…"
      : status === ConnectionStatus.Reconnecting
        ? "Lost the server. Reconnecting in the background…"
        : help
          ? "Couldn't connect."
          : "Not connected.";
  const extra = handles.filter((c) => c.connectionId !== conn?.connectionId).map((c) => c.connectionId);
  const editFirst = help?.fix === "edit";

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-6 py-6">
      <header className="space-y-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold text-content">{profile.name}</h2>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted">
            <StatusDot status={status === ConnectionStatus.Connecting ? status : help ? ConnectionStatus.Failed : status} />
            {sentence}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {status === ConnectionStatus.Connecting ? (
            <Button icon="replay" iconClassName="animate-spin" disabled>
              Connecting…
            </Button>
          ) : connected && conn ? (
            props.active ? (
              <Button icon="dashboard" onClick={props.onOpenOverview}>
                Open overview
              </Button>
            ) : (
              <Button icon="check" onClick={() => props.onMakeActive(conn.connectionId)}>
                Make active
              </Button>
            )
          ) : status !== ConnectionStatus.Reconnecting ? (
            <>
              {editFirst && (
                <Button icon="pencil" onClick={props.onEdit}>
                  Edit profile
                </Button>
              )}
              <Button variant={editFirst ? "outline" : "primary"} icon={help ? "replay" : "link"} onClick={props.onConnect}>
                {help ? "Try again" : "Connect"}
              </Button>
            </>
          ) : null}
          {conn && (connected || status === ConnectionStatus.Reconnecting) && (
            <Button variant="outline" icon="x" disabled={props.disconnecting} onClick={() => props.onDisconnect([conn.connectionId])}>
              Disconnect
            </Button>
          )}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          {!editFirst && <IconButton icon="pencil" label="Edit profile" onClick={props.onEdit} />}
          <IconButton icon="copy" label="Duplicate profile" onClick={props.onDuplicate} />
          <IconButton icon="trash" label="Delete profile" onClick={props.onDelete} />
        </div>
      </header>

      {help && failure && (
        <div role="alert" className="flex gap-3 rounded-lg border border-danger/25 bg-danger/5 p-4">
          <Icon name="alert" size={18} className="mt-0.5 shrink-0 text-danger" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-sm font-medium text-content">{help.summary}</p>
            {help.hint && <p className="text-sm text-muted">{help.hint}</p>}
            {failure.raw && <p className="break-words font-mono text-xs text-faint">{failure.raw}</p>}
          </div>
        </div>
      )}

      {extra.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm">
          <span className="text-muted">
            This profile has {extra.length + 1} connections open. Only one is shown here.
          </span>
          <Button size="sm" variant="outline" onClick={() => props.onDisconnect(extra)} disabled={props.disconnecting}>
            Close the other {extra.length === 1 ? "one" : extra.length}
          </Button>
        </div>
      )}

      {connected && conn?.serverInfo && (
        <Section title="Session">
          <Facts>
            {conn.authority !== UserAuthority.ReadWrite && (
              <Fact label="Access here">{AUTHORITY_LABEL[conn.authority]}</Fact>
            )}
            <Fact label="Logged in as">
              <IdentityLine identity={identity.data} loading={identity.isLoading} error={identity.error} />
            </Fact>
            <Fact label="Server">
              <Lit>{conn.serverInfo.serverName}</Lit>
              {conn.serverInfo.cluster && (
                <span className="text-muted">
                  {" "}
                  in cluster <Lit>{conn.serverInfo.cluster}</Lit>
                </span>
              )}
            </Fact>
            <Fact label="NATS version">
              <Lit>{conn.serverInfo.version}</Lit>
            </Fact>
            <Fact label="Client ID" tip="The server's number for this connection (cid). Search for it in the server log or in /connz.">
              {conn.serverInfo.clientId != null ? <Lit>{conn.serverInfo.clientId}</Lit> : <span className="text-faint">not reported</span>}
            </Fact>
            <Fact label="JetStream">{conn.serverInfo.jetstream ? "Available" : <span className="text-muted">Not enabled on this server</span>}</Fact>
            <Fact label="Largest message" tip="The server's max_payload. A publish bigger than this is refused.">
              {fmtSize(conn.serverInfo.maxPayload)}
            </Fact>
          </Facts>
        </Section>
      )}

      <SettingsSection profile={profile} onEdit={props.onEdit} />

      <Section title="Use it from a terminal">
        <p className="text-sm text-muted">
          Saves a <Lit>nats</Lit> CLI context with the same server and login.
          {["userPassword", "token", "nKey", "jwt"].includes(profile.auth.kind) && " Secrets aren't copied: fill in the placeholder before you run it."}
        </p>
        <Command text={natsContextCommand(profile)} />
      </Section>
    </div>
  );
}

function IdentityLine(props: { identity?: SessionIdentityDto; loading: boolean; error: unknown }): JSX.Element {
  const me = props.identity;
  if (props.loading) return <span className="text-faint">Asking the server…</span>;
  if (props.error) return <span className="text-muted">Unknown: {errorMessage(props.error)}</span>;
  if (!me) return <span className="text-faint">—</span>;
  if (me.source === IdentitySource.Unknown) {
    return (
      <span className="text-muted">
        Unknown. <span className="text-faint">{me.reason}</span>
      </span>
    );
  }
  const user = me.user ?? "";
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      {user ? (
        <span title={isNkeyUser(user) ? user : undefined}>
          <Lit>{shortUser(user)}</Lit>
          {isNkeyUser(user) && <span className="text-muted"> (NKey)</span>}
        </span>
      ) : (
        <span className="text-muted">no user</span>
      )}
      {me.account && (
        <span className="text-muted">
          in account <Lit>{me.account}</Lit>
        </span>
      )}
      {user && isNkeyUser(user) && <CopyButton text={user} label="Copy the NKey public key" />}
    </span>
  );
}

function SettingsSection({ profile, onEdit }: { profile: ConnectionProfile; onEdit: () => void }): JSX.Element {
  const login = loginSummary(profile.auth);
  const tls = profile.tls?.enabled ? profile.tls : undefined;
  const encrypted = usesTls(profile);
  const sendsSecret = profile.auth.kind === "userPassword" || profile.auth.kind === "token";
  const custom = profile.monitorUrl?.trim();
  const prefix = profile.options.inboxPrefix?.trim();

  return (
    <Section
      title="Settings"
      aside={
        <Button size="sm" variant="ghost" icon="pencil" onClick={onEdit}>
          Edit
        </Button>
      }
    >
      <Facts>
        <Fact label={profile.servers.length > 1 ? "Servers" : "Server"}>
          <span className="flex flex-col">
            {profile.servers.map((s) => (
              <span key={s} className="flex items-center gap-1">
                <Lit>{s}</Lit>
                <CopyButton text={s} label="Copy the address" />
              </span>
            ))}
          </span>
        </Fact>
        <Fact label="Login">
          <LoginText auth={profile.auth} who={login.who} />
        </Fact>
        <Fact label="TLS">
          {encrypted ? (
            <span>
              On
              {tls?.caCertPath && (
                <span className="text-muted">
                  , trusting the CA in <Lit>{tls.caCertPath}</Lit>
                </span>
              )}
              {tls?.clientCertPath && <span className="text-muted">, with a client certificate</span>}
              {tls?.insecureSkipVerify && <span className="block text-danger">The server's certificate isn't checked.</span>}
            </span>
          ) : (
            <span className="text-muted">Off</span>
          )}
        </Fact>
        <Fact
          label="Inbox prefix"
          tip="Replies to requests and JetStream calls arrive on subjects starting with this. A user who may only subscribe under its own prefix needs it set here."
        >
          {prefix ? (
            <Lit>{prefix}</Lit>
          ) : (
            <span>
              <Lit>_INBOX</Lit> <span className="text-muted">(default)</span>
            </span>
          )}
        </Fact>
        <Fact label="Monitoring" tip="The server's HTTP monitoring endpoint, read by Overview and Metrics.">
          <Lit>{custom || monitorBase(profile.servers)}</Lit>{" "}
          <span className="text-muted">{custom ? "(set in this profile)" : "(assumed: server host, port 8222)"}</span>
        </Fact>
      </Facts>
      {sendsSecret && !encrypted && !isLoopbackOnly(profile.servers) && (
        <p className="flex items-start gap-2 text-sm text-warning">
          <Icon name="alert" size={15} className="mt-0.5 shrink-0" />
          The {profile.auth.kind === "token" ? "token" : "password"} crosses the network unencrypted. Use a tls:// address outside a trusted network.
        </p>
      )}
    </Section>
  );
}

function LoginText({ auth, who }: { auth: ConnectionAuth; who?: string }): JSX.Element {
  const kept = <span className="text-muted">, kept in the OS keychain</span>;
  switch (auth.kind) {
    case "userPassword":
      return (
        <span>
          Password for <Lit>{who ?? "?"}</Lit>
          {kept}
        </span>
      );
    case "token":
      return <span>Token{kept}</span>;
    case "creds":
      return (
        <span>
          Creds file <Lit>{auth.data.credsPath}</Lit> <span className="text-muted">(read on every connect)</span>
        </span>
      );
    case "nKey":
      return <span>NKey seed{kept}</span>;
    case "jwt":
      return <span>User JWT, with its NKey seed{kept}</span>;
    default:
      return <span className="text-muted">None: the server lets anyone in</span>;
  }
}

// --- layout bits ----------------------------------------------------------------

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section className="space-y-3 border-t border-border pt-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-content">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Facts({ children }: { children: ReactNode }): JSX.Element {
  return <dl className="grid grid-cols-[9.5rem_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm">{children}</dl>;
}

function Fact({ label, tip, children }: { label: string; tip?: string; children: ReactNode }): JSX.Element {
  return (
    <>
      <dt className="flex items-center gap-1 text-muted">
        {label}
        {tip && <InfoTip text={tip} />}
      </dt>
      <dd className="min-w-0 break-words text-content">{children}</dd>
    </>
  );
}

/** A literal the user may type or search for: a subject, user, address, version. */
function Lit({ children }: { children: ReactNode }): JSX.Element {
  return <span className="font-mono text-code text-content">{children}</span>;
}

/** `1048576` → `1 MiB`. */
function fmtSize(bytes: number): string {
  return fmtBytes(bytes).replace(/\.0 /, " ");
}

function FormPane({ title, intro, children }: { title: string; intro?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className="mx-auto max-w-2xl space-y-5 px-6 py-6">
      <h2 className="text-lg font-semibold text-content">{title}</h2>
      {intro}
      {children}
    </div>
  );
}

/** A shell command to copy: wraps rather than scrolling under the copy button. */
function Command({ text }: { text: string }): JSX.Element {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2.5">
      <span aria-hidden className="select-none font-mono text-xs leading-relaxed text-faint">
        $
      </span>
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-content">{text}</code>
      <CopyButton text={text} label="Copy the command" />
    </div>
  );
}

function QuickStart(): JSX.Element {
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted">No server yet? Start one on this machine with Docker, then save the profile below as it is.</p>
      <Command text="docker run --rm -p 4222:4222 -p 8222:8222 nats -js -m 8222" />
    </div>
  );
}

// --- form ---------------------------------------------------------------------

const AUTHORITY_HINT: Record<UserAuthority, string> = {
  [UserAuthority.ReadWrite]: "",
  [UserAuthority.Read]: "Publishing, request-reply, acks, and every create, edit, delete and purge are turned off.",
  [UserAuthority.Write]:
    "Stream, consumer, bucket and key names stay listed, so you can act on them. Message contents, values, files, Live Tail and monitoring are turned off.",
};

/** Compare addresses loosely: `nats://Host:4222/` and `host:4222` are the same server. */
function normalizeServerUrl(s: string): string {
  let url = s.trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  return displayAddress(url).toLowerCase();
}

/**
 * Create or edit a connection profile. `initial` edits a saved profile in
 * place; `template` starts a new one from a copy (secrets aren't copied).
 * The monitoring URL lives here too, so it's set once per connection.
 */
export function ProfileForm(props: {
  initial?: ConnectionProfile;
  template?: ConnectionProfile;
  existing: ConnectionProfile[];
  pending: boolean;
  error: string | null;
  submitLabel: string;
  /** Label for the save-and-connect button; shown with `onSubmitAndConnect`. */
  connectLabel?: string;
  /** A line under the buttons, e.g. when changes apply. */
  note?: string;
  /** A field to open and focus, when another view sent the user here for it. */
  focus?: "monitorUrl";
  onCancel?: () => void;
  onSubmit: (input: ConnectionProfileInput) => void;
  onSubmitAndConnect?: (input: ConnectionProfileInput) => void;
}): JSX.Element {
  const editing = props.initial !== undefined;
  const init = props.initial ?? props.template;
  // Every auth kind the backend supports is editable here: falling back to "none"
  // for an unknown kind would silently wipe a profile's auth on save.
  const initAuthKind: AuthKind = init?.auth.kind ?? "none";
  const [name, setName] = useState(props.initial?.name ?? (props.template ? `${props.template.name} (copy)` : "Local"));
  const [server, setServer] = useState(init?.servers.join(", ") ?? "nats://127.0.0.1:4222");
  const [serverTouched, setServerTouched] = useState(false);
  const [monitorUrl, setMonitorUrl] = useState(init?.monitorUrl ?? "");
  const [inboxPrefix, setInboxPrefix] = useState(init?.options.inboxPrefix ?? "");
  const [authority, setAuthority] = useState(init?.authority ?? UserAuthority.ReadWrite);
  const [environment, setEnvironment] = useState<Environment | "">(init?.environment ?? "");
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

  // Sent here for the monitoring URL: show it and put the cursor in it.
  const monitorRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.focus !== "monitorUrl") return;
    monitorRef.current?.scrollIntoView({ block: "center" });
    monitorRef.current?.focus();
  }, [props.focus]);

  const servers = parseServerList(server);
  const serverError = serverListError(server);
  const tlsScheme = servers.some((s) => /^(tls|wss):\/\//i.test(s));

  // Note (don't block: other credentials for the same server is a normal
  // setup) when a typed address matches another saved profile.
  const duplicate = serverTouched
    ? props.existing.find(
        (p) => p.id !== props.initial?.id && p.servers.some((s) => servers.some((t) => normalizeServerUrl(s) === normalizeServerUrl(t))),
      )
    : undefined;

  const buildAuth = (): ConnectionAuth => {
    if (authKind === "userPassword") return { kind: "userPassword", data: { username, password: password || undefined } };
    if (authKind === "token") return { kind: "token", data: { token: token || undefined } };
    if (authKind === "creds") return { kind: "creds", data: { credsPath: credsPath.trim() } };
    if (authKind === "nKey") return { kind: "nKey", data: { seed: seed.trim() || undefined } };
    if (authKind === "jwt") return { kind: "jwt", data: { jwt: jwt.trim(), seed: seed.trim() || undefined } };
    return { kind: "none" };
  };

  // A secret may be left blank only when editing a profile that already has
  // one stored in the keychain for this same auth kind; otherwise connect
  // would fail with a missing-secret error.
  const hasStoredSecret = editing && init?.auth.kind === authKind;
  const authIncomplete =
    (authKind === "creds" && credsPath.trim() === "") ||
    (authKind === "jwt" && jwt.trim() === "") ||
    ((authKind === "nKey" || authKind === "jwt") && seed.trim() === "" && !hasStoredSecret);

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

  const build = (): ConnectionProfileInput => ({
    name: name.trim(),
    servers,
    auth: buildAuth(),
    tls: buildTls(),
    monitorUrl: monitorUrl.trim() || undefined,
    // Read and write is the default, stored as absent.
    authority: authority === UserAuthority.ReadWrite ? undefined : authority,
    environment: environment || undefined,
    options: {
      ...(init?.options ?? { reconnectDelayMs: 2000, connectTimeoutMs: 5000, pingIntervalMs: 30000, noEcho: false }),
      inboxPrefix: inboxPrefix.trim() || undefined,
    },
  });

  const blocked = props.pending || name.trim() === "" || serverError !== null || authIncomplete || inboxError !== null;
  const secretHint = editing ? "Leave blank to keep existing" : undefined;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!blocked) props.onSubmit(build());
      }}
      className="space-y-6"
    >
      <FormSection title="Server">
        <Field label="Name">
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
        </Field>
        <Field
          label="Address"
          hint={serverError && serverTouched ? undefined : "Several servers of one cluster? Separate them with commas."}
          error={serverTouched ? serverError : null}
        >
          <input
            className="field font-mono"
            value={server}
            onChange={(e) => {
              setServer(e.target.value);
              setServerTouched(true);
            }}
            placeholder="nats://host:4222"
            spellCheck={false}
            aria-invalid={serverTouched && serverError !== null}
          />
        </Field>
        {duplicate && (
          <p className="flex items-start gap-2 text-xs text-muted">
            <Icon name="info" size={14} className="mt-px shrink-0 text-accent" />
            <span>
              The profile "{duplicate.name}" uses this address too. That's expected when this one logs in as someone else.
            </span>
          </p>
        )}
      </FormSection>

      <FormSection
        title="Login"
        note={
          props.template && !editing && props.template.auth.kind !== "none"
            ? `Secrets aren't copied from "${props.template.name}": enter them again.`
            : "Passwords, tokens and seeds are kept in the OS keychain, never in the profile."
        }
      >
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
          <div className="grid grid-cols-2 gap-3">
            <Field label="User" error={pastedSecretIssue(username, "user name")}>
              <input
                className="field font-mono"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
            <Field
              label="Password"
              error={pastedSecretIssue(password, "password")}
              hint={hasStoredSecret && password === "" ? "A password is saved for this login, and connecting uses it. Type a new one to replace it." : undefined}
            >
              <input
                className="field"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={hasStoredSecret ? "•••••••• (saved)" : "Password"}
                autoComplete="new-password"
              />
            </Field>
          </div>
        )}
        {authKind === "token" && (
          <Field label="Token" error={pastedSecretIssue(token, "token")}>
            <input
              className="field"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={hasStoredSecret ? secretHint : "Token"}
              autoComplete="off"
            />
          </Field>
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
              className="field min-h-[4.5rem] resize-y break-all font-mono text-2xs"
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
              placeholder={hasStoredSecret ? secretHint : "SUA…"}
              spellCheck={false}
              autoComplete="off"
            />
          </div>
        )}
      </FormSection>

      <FormSection
        title="Environment"
        note="What this server is used for. Production is marked on every page, and asks you to type a name before anything is deleted or purged."
      >
        <Select
          value={environment}
          onChange={(v) => setEnvironment(v as Environment | "")}
          options={[
            { value: "", label: "Not set" },
            ...Object.values(Environment).map((value) => ({ value, label: ENVIRONMENT_LABEL[value] })),
          ]}
        />
        {environment === Environment.Production && authority === UserAuthority.ReadWrite && (
          <p className="text-xs text-muted">To only look at production, also set Access below to Read-only.</p>
        )}
      </FormSection>

      <FormSection
        title="Access"
        note="What NATS Studio itself will do on this connection, to guard against mistakes. It can only narrow what the server allows, and doesn't change the user's permissions."
      >
        <Select
          value={authority}
          onChange={(v) => setAuthority(v as UserAuthority)}
          options={[UserAuthority.ReadWrite, UserAuthority.Read, UserAuthority.Write].map((value) => ({
            value,
            label: AUTHORITY_LABEL[value],
          }))}
        />
        {authority !== UserAuthority.ReadWrite && <p className="text-xs text-muted">{AUTHORITY_HINT[authority]}</p>}
      </FormSection>

      <FormSection title="TLS">
        <label className="flex items-center gap-2 text-sm text-content">
          <input type="checkbox" className="accent-accent" checked={tlsEnabled} onChange={(e) => setTlsEnabled(e.target.checked)} />
          Enable TLS
        </label>
        {tlsScheme && !tlsEnabled && (
          <p className="text-xs text-muted">A tls:// address always uses TLS. Turn this on only to set a CA or a client certificate.</p>
        )}
        {tlsEnabled && (
          <div className="space-y-3">
            <PathField
              label={<TipLabel tip="PEM file of the CA that signed the server certificate. Leave blank to trust the OS root store.">CA certificate</TipLabel>}
              value={caCertPath}
              onChange={setCaCertPath}
              placeholder="ca.pem"
            />
            <details className="group" open={Boolean(init?.tls?.clientCertPath || init?.tls?.clientKeyPath)}>
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-content [&::-webkit-details-marker]:hidden">
                <Icon name="chevron-right" size={14} className="text-muted transition-transform group-open:rotate-90" />
                Mutual TLS (optional)
                <span className="font-normal text-muted">only if the server asks for a client certificate</span>
              </summary>
              <div className="mt-3">
                <div className="grid grid-cols-2 gap-3">
                  <PathField
                    label={<TipLabel tip="Client certificate (PEM) for mutual TLS. Requires the matching key.">Client certificate</TipLabel>}
                    value={clientCertPath}
                    onChange={setClientCertPath}
                    placeholder="client-cert.pem"
                  />
                  <PathField
                    label={<TipLabel tip="Private key (PEM) for the client certificate.">Client key</TipLabel>}
                    value={clientKeyPath}
                    onChange={setClientKeyPath}
                    placeholder="client-key.pem"
                  />
                </div>
              </div>
            </details>
            <div className="space-y-1">
              <TipLabel tip="Override the hostname used for certificate verification (SNI). Leave blank to use the host from the server address.">
                SNI (optional)
              </TipLabel>
              <input className="field font-mono" value={sni} onChange={(e) => setSni(e.target.value)} placeholder="server.example.com" />
            </div>
            <label className="flex items-start gap-2 text-xs font-medium text-danger">
              <input
                type="checkbox"
                className="mt-0.5 accent-danger"
                checked={insecureSkipVerify}
                onChange={(e) => setInsecureSkipVerify(e.target.checked)}
              />
              <span className="flex items-center gap-1">
                Skip certificate verification
                <InfoTip text="DANGEROUS: disables authentication of the server certificate, exposing the connection to man-in-the-middle attacks. Use only for local dev with self-signed certs." />
              </span>
            </label>
          </div>
        )}
      </FormSection>

      <details
        className="group border-t border-border pt-5"
        open={Boolean(init?.monitorUrl || init?.options.inboxPrefix || props.focus === "monitorUrl")}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-content [&::-webkit-details-marker]:hidden">
          <Icon name="chevron-right" size={14} className="text-muted transition-transform group-open:rotate-90" />
          Advanced
          <span className="font-normal text-muted">monitoring URL, inbox prefix</span>
        </summary>
        <div className="mt-3 space-y-3">
          <div className="space-y-1">
            <TipLabel tip="HTTP monitoring endpoint for this server (varz/connz). Leave blank to assume http://<host>:8222 from the server address.">
              Monitoring URL (optional)
            </TipLabel>
            <input
              className="field font-mono"
              value={monitorUrl}
              onChange={(e) => setMonitorUrl(e.target.value)}
              placeholder="http://host:8222 (auto)"
              spellCheck={false}
              ref={monitorRef}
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
              spellCheck={false}
              aria-invalid={inboxError !== null}
            />
            {inboxError && <p className="text-2xs text-danger">{inboxError}</p>}
          </div>
        </div>
      </details>

      {props.error && (
        <p role="alert" className="rounded-lg border border-danger/25 bg-danger/5 px-3 py-2 text-sm text-danger">
          {props.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-5">
        {props.onSubmitAndConnect && (
          <Button type="button" icon="link" disabled={blocked} onClick={() => props.onSubmitAndConnect?.(build())}>
            {props.connectLabel ?? "Save and connect"}
          </Button>
        )}
        <Button type="submit" variant={props.onSubmitAndConnect ? "outline" : "primary"} icon={editing ? "check" : "plus"} disabled={blocked}>
          {props.pending ? "Saving…" : props.submitLabel}
        </Button>
        {props.onCancel && (
          <Button type="button" variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
        {props.note && <span className="text-xs text-muted">{props.note}</span>}
      </div>
    </form>
  );
}

function FormSection({ title, note, children }: { title: string; note?: string; children: ReactNode }): JSX.Element {
  return (
    <fieldset className="space-y-3 border-t border-border pt-5 first:border-t-0 first:pt-0">
      <legend className="sr-only">{title}</legend>
      <div aria-hidden className="text-sm font-semibold text-content">
        {title}
      </div>
      {note && <p className="-mt-1 text-xs text-muted">{note}</p>}
      {children}
    </fieldset>
  );
}

function Field(props: { label: string; hint?: string; error?: string | null; children: ReactNode }): JSX.Element {
  return (
    <div className="space-y-1">
      <label className="block space-y-1">
        <span className="text-xs font-medium text-muted">{props.label}</span>
        {props.children}
      </label>
      {props.error ? (
        <p className="text-xs text-danger">{props.error}</p>
      ) : (
        props.hint && <p className="text-xs text-faint">{props.hint}</p>
      )}
    </div>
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
          spellCheck={false}
        />
        <Button type="button" size="sm" variant="outline" onClick={() => void browse()}>
          Browse
        </Button>
      </div>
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
