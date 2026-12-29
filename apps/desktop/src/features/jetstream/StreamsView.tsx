import { useEffect, useRef, useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, StreamDiscard, StreamRetention, StreamStorage } from "@bindings";
import type { StreamConfigDto, StreamInfoDto } from "@bindings";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useJsTarget, useUiStore } from "../../lib/uiStore";
import { useAccess } from "../../lib/access";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Button, EmptyState, IconButton, Panel, SearchInput, SectionLabel, cx } from "../../components/ui";
import { Subject } from "../../components/Subject";
import { plural } from "../../lib/words";
import { Icon } from "../../components/Icon";
import { Select } from "../../components/Select";
import { TypeToConfirm } from "../../components/TypeToConfirm";
import { useProduction } from "../../lib/production";
import { useConfirm } from "../../components/ConfirmDialog";
import { errorMessage } from "../messaging/message";
import { durationInput, fmtAge, fmtBytes, fmtCount, fmtDuration, parseCount, parseDuration, parseSize, sizeInput } from "./jsFormat";
import { cliRecipe, streamApiConfig, streamEditDiff, streamEditWarnings } from "./jsModel";
import {
  ChangePreview,
  CodeBlock,
  CopyButton,
  DetailSection,
  Drawer,
  Field,
  KV,
  LOCKED_HINT,
  moveSelection,
  SortHeader,
  sortRows,
  Tabs,
  UsageBar,
  type Sort,
} from "./jsUi";

const streamsKey = (connId: string): [string, string] => ["streams", connId];

/** Parse an optional positive integer field; blank / non-positive -> undefined. */
function parseOptInt(raw: string): number | undefined {
  const t = raw.trim();
  if (t === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

/** Split a comma / newline separated subjects field into a clean list. */
function parseSubjects(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const RETENTION_LABEL: Record<StreamRetention, string> = {
  [StreamRetention.Limits]: "Limits",
  [StreamRetention.Interest]: "Interest",
  [StreamRetention.WorkQueue]: "Work queue",
};

type Col = "name" | "subjects" | "messages" | "bytes" | "consumers" | "lastSeq";
const TABS = ["Overview", "Config", "JSON", "CLI"] as const;
type Tab = (typeof TABS)[number];

export function StreamsView(): JSX.Element {
  return <RequireConnection>{(connId) => <Streams connId={connId} />}</RequireConnection>;
}

function Streams({ connId }: { connId: string }): JSX.Element {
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

  const remove = useMutation({
    mutationFn: (name: string) => ipc.jetstream.deleteStream({ connectionId: connId, name }),
    onSettled: () => qc.invalidateQueries({ queryKey: streamsKey(connId) }),
  });

  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort<Col>>({ key: "name", dir: "asc" });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<StreamInfoDto | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<string | null>(null);
  useJsTarget("streams", (t) => setSelected(t.stream));

  const items = streams.data?.streams ?? [];
  const needle = q.trim().toLowerCase();
  const filtered =
    needle === ""
      ? items
      : items.filter(
          (s) =>
            s.config.name.toLowerCase().includes(needle) ||
            (s.config.description ?? "").toLowerCase().includes(needle) ||
            s.config.subjects.some((subj) => subj.toLowerCase().includes(needle)),
        );
  const rows = sortRows(filtered, sort, (s, key) => {
    switch (key) {
      case "name":
        return s.config.name;
      case "subjects":
        return s.config.subjects.join(",");
      case "messages":
        return s.state.messages ?? 0;
      case "bytes":
        return s.state.bytes ?? 0;
      case "consumers":
        return s.state.consumerCount ?? 0;
      case "lastSeq":
        return s.state.lastSeq ?? 0;
    }
  });
  // Keep the selection while it exists; otherwise show the first row.
  const current = rows.find((s) => s.config.name === selected) ?? rows[0] ?? null;

  const askDelete = (s: StreamInfoDto): void => {
    void confirm({
      title: `Delete stream "${s.config.name}"?`,
      typeName: s.config.name,
      description: "This cannot be undone.",
      consequences: [
        `${plural(s.state.messages ?? 0, "stored message")} will be permanently deleted.`,
        `${plural(s.state.consumerCount ?? 0, "consumer")} will be deleted with it.`,
      ],
      confirmLabel: "Delete stream",
      confirmIcon: "x",
    }).then((ok) => {
      if (ok) remove.mutate(s.config.name);
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2.5">
        <div className="w-full max-w-xs">
          <SearchInput value={q} onChange={setQ} placeholder="Filter by name, subject, description…" />
        </div>
        {items.length > 0 && (
          <span className="text-xs text-muted">
            {needle ? `${filtered.length} of ${plural(items.length, "stream")}` : plural(items.length, "stream")}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <IconButton
            icon="replay"
            label="Refresh"
            className={streams.isFetching ? "[&_svg]:animate-spin" : undefined}
            onClick={() => void streams.refetch()}
            disabled={streams.isFetching}
          />
          <Button size="sm" icon="plus" onClick={() => setCreating(true)} disabled={!!writeBlocked} title={writeBlocked}>
            New stream
          </Button>
        </div>
      </div>

      {(streams.isError || remove.isError) && (
        <p className="border-b border-border px-4 py-2 text-xs text-danger">
          {errorMessage(streams.error ?? remove.error)}
        </p>
      )}

      {streams.data && items.length === 0 ? (
        <EmptyState
          title="No streams"
          action={
            <Button icon="plus" onClick={() => setCreating(true)} disabled={!!writeBlocked} title={writeBlocked}>
              New stream
            </Button>
          }
        >
          A stream stores the messages published to its subjects. Create one to start persisting traffic.
        </EmptyState>
      ) : (
        <SplitPane id="streams-table" className="min-h-0 flex-1" initial={56} min={32} max={78} stackBelow={1024}>
          <div
            className="h-full min-h-0 overflow-auto outline-none"
            tabIndex={0}
            onKeyDown={(e) => {
              const next = moveSelection(
                rows.map((r) => r.config.name),
                current?.config.name ?? null,
                e.key,
              );
              if (next !== (current?.config.name ?? null)) {
                e.preventDefault();
                setSelected(next);
              }
            }}
          >
            {!streams.data ? (
              !streams.isError && <p className="px-4 py-8 text-center text-xs text-muted">Loading streams…</p>
            ) : rows.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted">No streams match “{q}”.</p>
            ) : (
              <table className="w-full min-w-[620px] text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-border bg-surface">
                  <tr>
                    <SortHeader label="Name" col="name" sort={sort} onSort={setSort} className="pl-4" />
                    <SortHeader label="Subjects" col="subjects" sort={sort} onSort={setSort} />
                    <th className="px-2 py-2 font-medium text-faint">Type</th>
                    <SortHeader label="Messages" col="messages" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Size" col="bytes" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Last seq" col="lastSeq" sort={sort} onSort={setSort} align="right" />
                    <SortHeader label="Cons." col="consumers" sort={sort} onSort={setSort} align="right" className="pr-4" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((s) => {
                    const active = current?.config.name === s.config.name;
                    return (
                      <tr
                        key={s.config.name}
                        onClick={() => setSelected(s.config.name)}
                        aria-selected={active}
                        className={cx(
                          "cursor-pointer border-b border-border/50 transition-colors",
                          active ? "bg-accent/10" : "hover:bg-surface-2/60",
                        )}
                      >
                        <td className={cx("py-2 pl-4 pr-2 font-medium", active ? "text-accent" : "text-content")}>
                          <span className="font-mono">{s.config.name}</span>
                        </td>
                        <td className="max-w-[220px] px-2 py-2 font-mono text-muted">
                          <span className="block truncate" title={s.config.subjects.join("\n")}>
                            {s.config.subjects[0] ? <Subject value={s.config.subjects[0]} /> : "—"}
                            {s.config.subjects.length > 1 && (
                              <span className="text-faint"> +{s.config.subjects.length - 1}</span>
                            )}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-muted">
                          {s.config.storage === StreamStorage.Memory ? (
                            <span className="text-warning">Memory</span>
                          ) : (
                            "File"
                          )}
                          , {(RETENTION_LABEL[s.config.retention] ?? s.config.retention).toLowerCase()}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono tabular-nums text-content" title={(s.state.messages ?? 0).toLocaleString()}>
                          {fmtCount(s.state.messages ?? 0)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono tabular-nums text-muted">{fmtBytes(s.state.bytes ?? 0)}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-right font-mono tabular-nums text-muted">
                          {(s.state.lastSeq ?? 0).toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap py-2 pl-2 pr-4 text-right font-mono tabular-nums text-muted">{s.state.consumerCount ?? 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {current ? (
            <StreamDetail
          writeBlocked={writeBlocked}
              key={current.config.name}
              info={current}
              onEdit={() => setEditing(current)}
              onPurge={() => setPurgeTarget(current.config.name)}
              onDelete={() => askDelete(current)}
            />
          ) : (
            <div />
          )}
        </SplitPane>
      )}

      <Drawer title="New stream" open={creating} onClose={() => setCreating(false)}>
        <StreamForm
          connId={connId}
          existing={items.map((s) => s.config.name)}
          onSaved={(name) => {
            setCreating(false);
            setSelected(name);
          }}
        />
      </Drawer>

      <Drawer title={`Edit stream ${editing?.config.name ?? ""}`} open={editing !== null} onClose={() => setEditing(null)}>
        {editing && (
          <StreamForm
            key={editing.config.name}
            connId={connId}
            existing={[]}
            editing={editing}
            onSaved={() => setEditing(null)}
          />
        )}
      </Drawer>

      {purgeTarget !== null && (
        <PurgeModal
          connId={connId}
          name={purgeTarget}
          onClose={() => setPurgeTarget(null)}
          onDone={() => {
            setPurgeTarget(null);
            void qc.invalidateQueries({ queryKey: streamsKey(connId) });
          }}
        />
      )}
    </div>
  );
}

function StreamDetail(props: { info: StreamInfoDto; writeBlocked?: string; onEdit: () => void; onPurge: () => void; onDelete: () => void }): JSX.Element {
  const { config, state } = props.info;
  const openJetStream = useUiStore((s) => s.openJetStream);
  const [tab, setTab] = useState<Tab>("Overview");
  const api = streamApiConfig(config);
  const limit = (v?: number): string | undefined => (v && v > 0 ? undefined : "unlimited");

  return (
    <div className="flex h-full min-h-0 flex-col border-l border-border bg-surface">
      <div className="space-y-2 px-4 pb-3 pt-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1">
              <h2 className="truncate font-mono text-base font-semibold text-content">{config.name}</h2>
              <CopyButton text={config.name} label="Copy stream name" />
            </div>
            {config.description && <p className="text-xs text-muted">{config.description}</p>}
            <p className="text-xs text-muted">
              <span className={config.storage === StreamStorage.Memory ? "text-warning" : undefined}>
                {config.storage === StreamStorage.Memory ? "Memory" : "File"} storage
              </span>
              , {(RETENTION_LABEL[config.retention] ?? config.retention).toLowerCase()} retention,{" "}
              {plural(config.numReplicas || 1, "replica")}
              {props.info.cluster && ` in ${props.info.cluster}`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" icon="inbox" onClick={() => openJetStream({ view: "browser", stream: config.name })}>
            Browse messages
          </Button>
          <Button size="sm" variant="outline" icon="users" onClick={() => openJetStream({ view: "consumers", stream: config.name })}>
            Consumers ({state.consumerCount ?? 0})
          </Button>
          <div className="ml-auto flex gap-1.5">
            <Button size="sm" variant="outline" icon="pencil" onClick={props.onEdit} disabled={!!props.writeBlocked} title={props.writeBlocked}>
              Edit
            </Button>
            <Button size="sm" variant="outline" icon="trash" onClick={props.onPurge} disabled={!!props.writeBlocked} title={props.writeBlocked}>
              Purge
            </Button>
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
            <DetailSection title="Usage">
              <UsageBar label="Messages" used={state.messages ?? 0} limit={config.maxMessages} fmt={(n) => n.toLocaleString()} />
              <UsageBar label="Size" used={state.bytes ?? 0} limit={config.maxBytes} fmt={fmtBytes} />
            </DetailSection>
            <DetailSection title="State">
              <KV
                rows={[
                  ["Sequence", `#${(state.firstSeq ?? 0).toLocaleString()} → #${(state.lastSeq ?? 0).toLocaleString()}`],
                  ["Deleted", (state.numDeleted ?? 0).toLocaleString(), "Messages removed from the middle of the sequence range (interior deletes)."],
                  ["Unique subjects", (state.numSubjects ?? 0).toLocaleString()],
                  ["Consumers", (state.consumerCount ?? 0).toLocaleString()],
                  [
                    "Created",
                    <span key="c" title={props.info.createdRfc3339}>
                      {fmtAge(props.info.createdRfc3339)}
                    </span>,
                  ],
                ]}
              />
            </DetailSection>
            <DetailSection title="Subjects">
              <ul className="font-mono text-xs text-content">
                {config.subjects.map((s) => (
                  <li key={s} className="flex items-center gap-1">
                    <span className="min-w-0 break-all">
                      <Subject value={s} />
                    </span>
                    <CopyButton text={s} label={`Copy ${s}`} />
                  </li>
                ))}
              </ul>
            </DetailSection>
          </>
        )}

        {tab === "Config" && (
          <KV
            rows={[
              ["Subjects", config.subjects.join(", ") || "—"],
              ["Retention", RETENTION_LABEL[config.retention] ?? config.retention],
              ["Storage", config.storage],
              ["Discard", config.discard === StreamDiscard.New ? "new (reject when full)" : "old (drop oldest when full)"],
              ["Replicas", String(config.numReplicas || 1)],
              ["Max messages", limit(config.maxMessages) ?? config.maxMessages!.toLocaleString()],
              ["Max bytes", limit(config.maxBytes) ?? fmtBytes(config.maxBytes!)],
              ["Max age", limit(config.maxAgeMs) ?? fmtDuration(config.maxAgeMs!)],
              ["Max message size", limit(config.maxMessageSize) ?? fmtBytes(config.maxMessageSize!)],
              ["Duplicate window", config.duplicateWindowMs ? fmtDuration(config.duplicateWindowMs) : "server default"],
              ["Description", config.description || "—"],
              ["Cluster", props.info.cluster ?? "—"],
            ]}
          />
        )}

        {tab === "JSON" && (
          <>
            <CodeBlock
              code={JSON.stringify(api, null, 2)}
              note={
                <>
                  Config in JetStream API format: what <span className="font-mono">$JS.API.STREAM.CREATE</span> and{" "}
                  <span className="font-mono">nats stream add --config</span> accept.
                </>
              }
            />
            <CodeBlock code={JSON.stringify(state, null, 2)} note="State snapshot (as reported by the server)." />
          </>
        )}

        {tab === "CLI" && (
          <CodeBlock
            code={cliRecipe("stream", `${config.name}.json`, api)}
            note="Recreates this stream on another server or account with the nats CLI."
          />
        )}
      </div>
    </div>
  );
}

const NAME_RE = /^[^\s.*>/\\]+$/;

/**
 * Create a stream, or edit one when `editing` is set. Editing locks what the
 * server never lets change (name, storage, retention to/from work queue) and
 * shows the changes and their consequences before saving.
 */
function StreamForm(props: {
  connId: string;
  existing: string[];
  editing?: StreamInfoDto;
  onSaved: (name: string) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const init = props.editing?.config;
  const isEdit = init !== undefined;
  // A new stream starts at its name: put the cursor there when the form opens.
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isEdit) nameRef.current?.focus();
  }, [isEdit]);
  const [name, setName] = useState(init?.name ?? "");
  const [description, setDescription] = useState(init?.description ?? "");
  const [subjectsRaw, setSubjectsRaw] = useState(init?.subjects.join("\n") ?? "");
  const [storage, setStorage] = useState<StreamStorage>(init?.storage ?? StreamStorage.File);
  const [retention, setRetention] = useState<StreamRetention>(init?.retention ?? StreamRetention.Limits);
  const [discard, setDiscard] = useState<StreamDiscard>(init?.discard ?? StreamDiscard.Old);
  const [replicas, setReplicas] = useState(String(init?.numReplicas || 1));
  const [maxMessages, setMaxMessages] = useState(init?.maxMessages ? String(init.maxMessages) : "");
  const [maxBytes, setMaxBytes] = useState(sizeInput(init?.maxBytes));
  const [maxAge, setMaxAge] = useState(durationInput(init?.maxAgeMs));
  const [maxMsgSize, setMaxMsgSize] = useState(sizeInput(init?.maxMessageSize));
  const [dupWindow, setDupWindow] = useState(durationInput(init?.duplicateWindowMs));

  const confirm = useConfirm();
  const production = useProduction();
  // Lower limits delete stored messages as soon as they are saved.
  const submit = async (config: StreamConfigDto): Promise<void> => {
    if (isEdit && production) {
      const ok = await confirm({
        title: `Save changes to "${config.name}"?`,
        description: "Lower limits delete the oldest messages at once.",
        typeName: config.name,
        confirmLabel: "Save changes",
      });
      if (!ok) return;
    }
    save.mutate(config);
  };

  const save = useMutation({
    mutationFn: (config: StreamConfigDto) =>
      isEdit
        ? ipc.jetstream.updateStream({ connectionId: props.connId, config })
        : ipc.jetstream.createStream({ connectionId: props.connId, config }),
    onSuccess: (_d, config) => {
      void qc.invalidateQueries({ queryKey: streamsKey(props.connId) });
      props.onSaved(config.name);
    },
  });

  const trimmed = name.trim();
  const nameError =
    trimmed === ""
      ? null
      : !NAME_RE.test(trimmed)
        ? "No spaces, dots, *, >, / or \\."
        : props.existing.includes(trimmed)
          ? "A stream with this name already exists."
          : null;
  const subjects = parseSubjects(subjectsRaw);
  const nMsgs = parseCount(maxMessages);
  const nBytes = parseSize(maxBytes);
  const nAge = parseDuration(maxAge);
  const nMsgSize = parseSize(maxMsgSize);
  const nDup = parseDuration(dupWindow);
  const bad = (v: number | undefined | null, what: string): string | null => (v === null ? `Not a valid ${what}.` : null);

  const config: StreamConfigDto = {
    name: trimmed,
    subjects,
    storage,
    retention,
    discard,
    maxMessages: nMsgs ?? undefined,
    maxBytes: nBytes ?? undefined,
    maxAgeMs: nAge ?? undefined,
    maxMessageSize: nMsgSize ?? undefined,
    numReplicas: Number(replicas),
    duplicateWindowMs: nDup ?? undefined,
    description: description.trim() || undefined,
  };
  const changes = init ? streamEditDiff(init, config, { bytes: fmtBytes, duration: fmtDuration }) : [];
  const warnings = props.editing ? streamEditWarnings(props.editing, config) : [];
  const valid =
    trimmed !== "" &&
    nameError === null &&
    subjects.length > 0 &&
    [nMsgs, nBytes, nAge, nMsgSize, nDup].every((v) => v !== null) &&
    (!isEdit || changes.length > 0);
  // Work queue retention can't be switched to or from after creation.
  const retentionLocked = isEdit && init.retention === StreamRetention.WorkQueue;
  const retentionOptions = [
    { value: StreamRetention.Limits, label: "Limits" },
    { value: StreamRetention.Interest, label: "Interest" },
    ...(isEdit && !retentionLocked ? [] : [{ value: StreamRetention.WorkQueue, label: "Work queue" }]),
  ];

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void submit(config);
      }}
    >
      <Field label="Name" error={nameError} hint={isEdit ? LOCKED_HINT : "Unique per account, e.g. ORDERS."}>
        <input
          className="field font-mono read-only:opacity-60"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="ORDERS"
          ref={nameRef}
          readOnly={isEdit}
          spellCheck={false}
        />
      </Field>
      <Field label="Subjects" hint={<>One per line or comma separated. Wildcards: <span className="font-mono">*</span> one token, <span className="font-mono">&gt;</span> the rest.</>}>
        <textarea
          className="field-mono min-h-[64px]"
          value={subjectsRaw}
          onChange={(e) => setSubjectsRaw(e.target.value)}
          placeholder={"orders.>\norders.eu.*"}
          spellCheck={false}
        />
      </Field>
      <Field label="Description (optional)">
        <input className="field" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Order lifecycle events" />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field
          label="Storage"
          hint={isEdit ? LOCKED_HINT : storage === StreamStorage.Memory ? "Lost on server restart." : "Persisted to disk."}
        >
          <Select
            disabled={isEdit}
            value={storage}
            onChange={(v) => setStorage(v as StreamStorage)}
            options={[
              { value: StreamStorage.File, label: "File" },
              { value: StreamStorage.Memory, label: "Memory" },
            ]}
          />
        </Field>
        <Field
          label="Retention"
          hint={
            retentionLocked
              ? "Work queue streams can't change retention."
              : retention === StreamRetention.Limits
              ? "Keep until a limit is hit."
              : retention === StreamRetention.Interest
                ? "Keep while consumers still need it."
                : "Each message goes to one consumer, then is removed."
          }
        >
          <Select
            disabled={retentionLocked}
            value={retention}
            onChange={(v) => setRetention(v as StreamRetention)}
            options={retentionOptions}
          />
        </Field>
        <Field label="When full" hint={discard === StreamDiscard.Old ? "Drop the oldest messages." : "Reject new publishes."}>
          <Select
            value={discard}
            onChange={(v) => setDiscard(v as StreamDiscard)}
            options={[
              { value: StreamDiscard.Old, label: "Discard old" },
              { value: StreamDiscard.New, label: "Discard new" },
            ]}
          />
        </Field>
        <Field label="Replicas" hint={isEdit ? "Scaling moves data between servers." : "More than 1 needs a cluster."}>
          <Select
            value={replicas}
            onChange={setReplicas}
            options={[...new Set(["1", "3", "5", String(init?.numReplicas || 1)])]
              .sort((a, b) => Number(a) - Number(b))
              .map((r) => ({ value: r, label: `R${r}` }))}
          />
        </Field>
      </div>

      <div className="space-y-3 rounded-lg border border-border p-3">
        <span className="text-xs font-semibold text-content">Limits</span>
        <span className="ml-2 text-2xs text-faint">Leave a field empty for no limit.</span>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Max messages" error={bad(nMsgs, "count")}>
            <input className="field font-mono" value={maxMessages} onChange={(e) => setMaxMessages(e.target.value)} placeholder="1_000_000" />
          </Field>
          <Field label="Max size" error={bad(nBytes, "size")}>
            <input className="field font-mono" value={maxBytes} onChange={(e) => setMaxBytes(e.target.value)} placeholder="10GiB" />
          </Field>
          <Field label="Max age" error={bad(nAge, "duration")}>
            <input className="field font-mono" value={maxAge} onChange={(e) => setMaxAge(e.target.value)} placeholder="7d" />
          </Field>
          <Field label="Max message size" error={bad(nMsgSize, "size")}>
            <input className="field font-mono" value={maxMsgSize} onChange={(e) => setMaxMsgSize(e.target.value)} placeholder="1MiB" />
          </Field>
          <Field label="Duplicate window" error={bad(nDup, "duration")} hint="Dedupe by Nats-Msg-Id. Default 2m.">
            <input className="field font-mono" value={dupWindow} onChange={(e) => setDupWindow(e.target.value)} placeholder="2m" />
          </Field>
        </div>
      </div>

      <details className="rounded-lg border border-border">
        <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted hover:text-content">
          Preview as JSON / CLI
        </summary>
        <div className="space-y-3 border-t border-border p-3">
          <CodeBlock code={cliRecipe("stream", `${trimmed || "STREAM"}.json`, streamApiConfig(config))} />
        </div>
      </details>

      {isEdit && <ChangePreview changes={changes} warnings={warnings} />}
      {save.isError && <p className="text-xs text-danger">{errorMessage(save.error)}</p>}
      <Button type="submit" icon={isEdit ? "check" : "plus"} className="w-full" disabled={!valid || save.isPending}>
        {isEdit
          ? save.isPending
            ? "Saving…"
            : changes.length === 0
              ? "No changes"
              : `Save ${changes.length} change${changes.length === 1 ? "" : "s"}`
          : save.isPending
            ? "Creating…"
            : "Create stream"}
      </Button>
    </form>
  );
}

type PurgeMode = "all" | "subject" | "keep" | "seq";

function PurgeModal({
  connId,
  name,
  onClose,
  onDone,
}: {
  connId: string;
  name: string;
  onClose: () => void;
  onDone: () => void;
}): JSX.Element {
  const [mode, setMode] = useState<PurgeMode>("all");
  const [subject, setSubject] = useState("");
  const [keep, setKeep] = useState("");
  const [seq, setSeq] = useState("");
  const [typed, setTyped] = useState("");
  const production = useProduction();

  const purge = useMutation({
    mutationFn: () =>
      ipc.jetstream.purgeStream({
        connectionId: connId,
        name,
        filter: mode === "subject" ? subject.trim() || undefined : undefined,
        keep: mode === "keep" ? parseOptInt(keep) : undefined,
        upToSeq: mode === "seq" ? parseOptInt(seq) : undefined,
      }),
    onSuccess: () => onDone(),
  });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      // Only a click on the dimmed area closes it, not one on the dialog's own padding.
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <Panel className="w-full max-w-sm space-y-3 p-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <SectionLabel>Purge “{name}”</SectionLabel>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="rounded-lg p-1 text-muted hover:bg-surface-2 hover:text-content"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <p className="text-xs text-danger">Purged messages are gone for good. This can't be undone.</p>

          <div className="space-y-1.5">
            {(
              [
                ["all", "Purge all messages"],
                ["subject", "By subject filter"],
                ["keep", "Keep N newest"],
                ["seq", "Up to sequence"],
              ] as [PurgeMode, string][]
            ).map(([m, label]) => (
              <label
                key={m}
                className={cx(
                  "flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs",
                  mode === m ? "border-accent/40 bg-accent/10 text-content" : "border-border text-muted",
                )}
              >
                <input
                  type="radio"
                  name="purge-mode"
                  checked={mode === m}
                  onChange={() => setMode(m)}
                />
                {label}
              </label>
            ))}
          </div>

          {mode === "subject" && (
            <input
              className="field font-mono"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="orders.eu.*"
            />
          )}
          {mode === "keep" && (
            <input
              className="field tabular-nums"
              value={keep}
              onChange={(e) => setKeep(e.target.value)}
              placeholder="100"
              inputMode="numeric"
            />
          )}
          {mode === "seq" && (
            <input
              className="field tabular-nums"
              value={seq}
              onChange={(e) => setSeq(e.target.value)}
              placeholder="5000"
              inputMode="numeric"
            />
          )}

          {production && <TypeToConfirm name={name} value={typed} onChange={setTyped} />}

          {purge.isError && <p className="text-xs text-danger">{errorMessage(purge.error)}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              icon="trash"
              onClick={() => purge.mutate()}
              disabled={(production && typed !== name) || purge.isPending}
            >
              {purge.isPending ? "Purging…" : "Purge"}
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
