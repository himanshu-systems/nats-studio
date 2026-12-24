import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc, BodyFormat, ErrorCode, NatsStudioError, PayloadEncoding, SavedRequestMode, type SavedRequestDto } from "@bindings";
import { useAccess } from "../../lib/access";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Badge, Button, IconButton, Panel, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { InfoTip } from "../../components/InfoTip";
import { NumberInput } from "../../components/NumberInput";
import { Select } from "../../components/Select";
import { SubjectInput } from "../../components/SubjectInput";
import { useConfirm } from "../../components/ConfirmDialog";
import { CopyButton } from "../jetstream/jsUi";
import { useActiveConnection } from "../../lib/activeConnection";
import { useIdentity, shortUser } from "../../lib/identity";
import { useUiStore } from "../../lib/uiStore";
import { rememberSubject } from "../../lib/subjectSuggest";
import { contextName } from "../connections/profileText";
import { explainError, fmtBytes, headersToRaw, hexdump, PUBLISH_CONFIRM_MS } from "./message";
import {
  BUILTINS,
  CONTENT_TYPE,
  DEFAULT_DRAFT,
  DraftError,
  FORMATS,
  MAX_COUNT,
  buildMessage,
  checkJsonBody,
  clampCount,
  formatOf,
  isBuiltin,
  isJsonFormat,
  matchesTemplate,
  messageValues,
  natsPubCommand,
  parseHeaderLines,
  parsePubAck,
  permits,
  prettifyJson,
  publishSubjectError,
  streamFor,
  undefinedPlaceholders,
  variesPerMessage,
  type AckResult,
  type BuiltMessage,
  type Draft,
  type JsonCheck,
} from "./publishDraft";
import { useTimeFormat } from "../../lib/time";

const SAVED_REQUESTS_KEY = ["savedRequests"] as const;
/** How long to wait for a stream to confirm it stored a message. */
const CONFIRM_TIMEOUT_MS = 2000;
/** Entries kept in the Sent list. */
const HISTORY = 50;
const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

interface Stored {
  stream: string;
  first: number;
  last: number;
  duplicates: number;
}

/** One press of Publish, as the Sent list shows it. */
interface Run {
  id: number;
  at: Date;
  /** The draft as it was sent, for "Load". */
  draft: Draft;
  total: number;
  sent: number;
  ms: number;
  /** Size of message 1: body plus headers. */
  bytes: number;
  outcome: "published" | "stored" | "stopped" | "failed";
  stored?: Stored;
  error?: { summary: string; hint: string; detail?: string };
}

/** A stream's reply that isn't "stored". */
class AckProblem extends Error {
  constructor(readonly ack: Exclude<AckResult, { kind: "stored" }>) {
    super(ack.kind === "refused" ? ack.description : "not a stream's reply");
  }
}

export function PublisherView(): JSX.Element {
  return <RequireConnection>{(connId) => <Publisher connId={connId} />}</RequireConnection>;
}

function Publisher({ connId }: { connId: string }): JSX.Element {
  const { active } = useActiveConnection();
  const info = active?.serverInfo;
  const openJetStream = useUiStore((s) => s.openJetStream);
  const [draft, setDraft] = useState<Draft>(DEFAULT_DRAFT);
  const patch = (p: Partial<Draft>): void => setDraft((d) => ({ ...d, ...p }));
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const varRefs = useRef<Map<number, HTMLInputElement>>(new Map());
  const [focusVar, setFocusVar] = useState<number | null>(null);
  // After "add variable", put the cursor in the new row once it has rendered.
  useEffect(() => {
    if (focusVar === null) return;
    varRefs.current.get(focusVar)?.focus();
    setFocusVar(null);
  }, [focusVar]);

  const identity = useIdentity(connId, true);
  const streams = useQuery({
    queryKey: ["streams", connId],
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    enabled: info?.jetstream === true,
    staleTime: 30_000,
  });
  const profiles = useQuery({ queryKey: ["connection", "profiles"], queryFn: () => ipc.connection.listProfiles() });
  const profile = profiles.data?.profiles.find((p) => p.id === active?.profileId);

  // --- what will be sent ------------------------------------------------------------
  const preview = useMemo(() => {
    const values = messageValues(draft.vars, 1);
    let built: BuiltMessage | null = null;
    let problem: string | null = null;
    try {
      built = buildMessage(draft, values);
    } catch (e) {
      problem = e instanceof DraftError ? e.message : String(e);
    }
    const json = isJsonFormat(draft.format) ? checkJsonBody(draft.body, values) : null;
    return { built, problem, json };
  }, [draft]);

  const subject = draft.subject.trim();
  const subjectError = publishSubjectError(draft.subject);
  const replyError = draft.replyTo.trim() === "" || draft.confirm ? null : publishSubjectError(draft.replyTo, "reply subject");
  const headerLines = useMemo(() => parseHeaderLines(draft.headers), [draft.headers]);
  const missing = useMemo(() => undefinedPlaceholders(draft), [draft]);
  const id = identity.data?.source === "server" ? identity.data : undefined;
  const who = id?.user ? shortUser(id.user) : "This user";
  const denied = !subjectError && id ? !permits(id.publish, subject) : false;
  const repliesBlocked = id?.checks.find((c) => c.id === "replies")?.access === "no";
  const stream = !subjectError && streams.data ? streamFor(streams.data.streams, subject) : undefined;
  const size = preview.built ? preview.built.bytes.length + preview.built.headerBytes : 0;
  const tooBig = info?.maxPayload != null && info.maxPayload > 0 && size > info.maxPayload;

  // --- sending --------------------------------------------------------------------------
  const [runs, setRuns] = useState<Run[]>([]);
  const nextId = useRef(1);
  const running = useRef<{ stop: boolean } | null>(null);
  const [progress, setProgress] = useState<{ sent: number; total: number } | null>(null);

  const { writeBlocked } = useAccess(connId);
  const blocker =
    writeBlocked ?? subjectError ?? replyError ?? preview.problem ?? (tooBig ? "The message is larger than this server accepts." : null);
  const canSend = blocker === null && progress === null;

  const send = async (): Promise<void> => {
    if (!canSend || running.current) return;
    const d = draft;
    const total = clampCount(d.count);
    const ctl = { stop: false };
    running.current = ctl;
    setProgress({ sent: 0, total });
    const started = performance.now();
    let painted = started;
    let sent = 0;
    let bytes = 0;
    let stored: Stored | undefined;
    const log = (r: Omit<Run, "id" | "at" | "draft" | "total" | "sent" | "ms" | "bytes">): void => {
      const run: Run = { id: nextId.current++, at: new Date(), draft: d, total, sent, ms: performance.now() - started, bytes, ...r };
      setRuns((prev) => [run, ...prev].slice(0, HISTORY));
    };
    try {
      for (let i = 1; i <= total; i += 1) {
        if (ctl.stop) break;
        const m = buildMessage(d, messageValues(d.vars, i));
        if (i === 1) bytes = m.bytes.length + m.headerBytes;
        if (d.confirm) {
          const reply = await ipc.pubsub.request({
            connectionId: connId,
            subject: m.subject,
            payload: m.payload,
            encoding: m.encoding,
            headers: m.headers,
            timeoutMs: CONFIRM_TIMEOUT_MS,
          });
          const ack = parsePubAck(reply);
          if (ack.kind !== "stored") throw new AckProblem(ack);
          stored = stored
            ? { ...stored, last: ack.seq, duplicates: stored.duplicates + (ack.duplicate ? 1 : 0) }
            : { stream: ack.stream, first: ack.seq, last: ack.seq, duplicates: ack.duplicate ? 1 : 0 };
        } else {
          // Core NATS has no acknowledgement. Waiting briefly for a refusal on
          // the first message fails a refused burst fast (instead of thousands
          // of violations in the server log); the last one covers the rest,
          // since the subject is the same throughout (ADR-0023 §2.3).
          const confirmMs = i === 1 || i === total ? PUBLISH_CONFIRM_MS : undefined;
          await ipc.pubsub.publish({
            connectionId: connId,
            subject: m.subject,
            payload: m.payload,
            encoding: m.encoding,
            headers: m.headers,
            reply: d.replyTo.trim() === "" ? undefined : d.replyTo.trim(),
            confirmMs,
          });
        }
        sent = i;
        const now = performance.now();
        if (now - painted > 80) {
          painted = now;
          setProgress({ sent, total });
        }
      }
      if (sent < total) log({ outcome: "stopped", stored });
      else log({ outcome: d.confirm ? "stored" : "published", stored });
      rememberSubject(d.subject);
    } catch (e) {
      // With a subscriber there, a subject no stream captures times out too.
      let unstored = false;
      if (d.confirm && isTimeout(e)) {
        const list = info?.jetstream === true ? (await streams.refetch()).data?.streams : [];
        unstored = list !== undefined && streamFor(list, d.subject.trim()) === undefined;
      }
      log({ outcome: "failed", stored, error: explainSend(e, d, unstored) });
    } finally {
      running.current = null;
      setProgress(null);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };

  // --- editing helpers ------------------------------------------------------------------
  const insertAtCursor = (text: string): void => {
    const el = bodyRef.current;
    if (!el) return patch({ body: draft.body + text });
    const start = el.selectionStart ?? draft.body.length;
    const end = el.selectionEnd ?? start;
    patch({ body: draft.body.slice(0, start) + text + draft.body.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  };
  const jumpTo = (line: number, column: number): void => {
    const el = bodyRef.current;
    if (!el) return;
    const lines = draft.body.split("\n");
    const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;
    el.focus();
    el.setSelectionRange(at, Math.min(at + 1, draft.body.length));
  };
  const addVar = (name = ""): void => {
    const index = draft.vars.length;
    patch({ vars: [...draft.vars, { name, value: "" }] });
    setFocusVar(index);
  };

  const pretty = isJsonFormat(draft.format) ? prettifyJson(draft.body) : null;
  const ct = CONTENT_TYPE[draft.format];
  const ownCt = headerLines.headers.some((h) => h.name.toLowerCase() === "content-type");
  const cli = preview.built
    ? natsPubCommand(preview.built, {
        context: profile ? contextName(profile.name) : undefined,
        reply: draft.confirm ? undefined : draft.replyTo.trim() || undefined,
        jetstream: draft.confirm,
      })
    : null;

  return (
    <SplitPane id="publisher" className="h-full gap-4 overflow-auto p-4" initial={60} min={42} max={76} stackBelow={1024}>
      {/* Catches Ctrl/Cmd+Enter bubbling up from any field below (send). The
          fields are the interactive elements; this wrapper only listens. */}
      <div role="presentation" className="h-full min-h-0 overflow-auto" onKeyDown={onKeyDown}>
        <Panel className="space-y-5 p-4">
          <TemplateBar draft={draft} onLoad={(d) => setDraft((cur) => ({ ...cur, ...d }))} />

          <section className="space-y-1.5" aria-label="Subject">
            <label htmlFor="publish-subject" className="text-xs font-medium text-muted">
              Subject
            </label>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1" id="publish-subject-wrap">
                <SubjectInput
                  literal
                  connId={connId}
                  value={draft.subject}
                  onChange={(v) => patch({ subject: v })}
                  placeholder="orders.new"
                  aria-label="Subject"
                />
              </div>
              {progress ? (
                <Button variant="outline" icon="x" onClick={() => running.current && (running.current.stop = true)}>
                  Stop
                </Button>
              ) : (
                <Button icon="send" onClick={() => void send()} disabled={!canSend} title={blocker ?? `Publish (${MOD}+Enter)`}>
                  {draft.count > 1 ? `Publish ${clampCount(draft.count).toLocaleString()}` : "Publish"}
                  <kbd className="ml-1 rounded border border-accent-content/30 px-1 text-[10px] font-normal opacity-80">{MOD} ↵</kbd>
                </Button>
              )}
            </div>
            <SubjectFacts
              error={subjectError}
              denied={denied}
              who={who}
              subject={subject}
              jetstream={info?.jetstream === true}
              streamsState={streams.isError ? "error" : streams.data ? "ok" : "loading"}
              stream={stream}
              confirm={draft.confirm}
              onBrowse={(s) => openJetStream({ view: "browser", stream: s })}
            />
          </section>

          <section className="space-y-1.5" aria-label="Body">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-muted">Body</span>
              <label className="w-44 shrink-0">
                <span className="sr-only">Body format</span>
                <Select value={draft.format} onChange={(v) => patch({ format: v as BodyFormat })} options={FORMATS} />
              </label>
              <div className="min-w-0 flex-1">
                <JsonStatus check={preview.json} onJump={jumpTo} />
              </div>
              {isJsonFormat(draft.format) && (
                <Button size="sm" variant="ghost" disabled={pretty === null || pretty === draft.body} onClick={() => pretty && patch({ body: pretty })}>
                  Prettify
                </Button>
              )}
            </div>
            <textarea
              ref={bodyRef}
              aria-label="Body"
              className="field-mono min-h-[200px] resize-y"
              value={draft.body}
              onChange={(e) => patch({ body: e.target.value })}
              spellCheck={false}
              placeholder={BODY_PLACEHOLDER[draft.format]}
            />
            <Placeholders vars={draft.vars} missing={missing} onInsert={(t) => insertAtCursor(t)} onDefine={addVar} />
          </section>

          <div className="grid gap-5 lg:grid-cols-2">
            <section className="space-y-1.5" aria-label="Headers">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-muted">Headers</span>
                <textarea
                  className="field-mono min-h-[76px] resize-y"
                  value={draft.headers}
                  onChange={(e) => patch({ headers: e.target.value })}
                  placeholder={"Nats-Msg-Id: {{uuid}}\nX-Trace-Id: {{uuid}}"}
                  spellCheck={false}
                />
              </label>
              <p className="text-[11px] text-faint">One per line, as Key: Value. Values can use placeholders.</p>
              {headerLines.issues.map((i) => (
                <p key={i.line} className={cx("text-xs", i.blocking ? "text-danger" : "text-warning")}>
                  {i.message}
                </p>
              ))}
              {ct && (
                <label className="flex items-center gap-2 pt-1 text-xs text-muted">
                  <input type="checkbox" checked={draft.contentType && !ownCt} disabled={ownCt} onChange={(e) => patch({ contentType: e.target.checked })} />
                  {ownCt ? (
                    "Your Content-Type header is sent as you wrote it."
                  ) : (
                    <span>
                      Add <code className="font-mono text-content">Content-Type: {ct}</code>
                    </span>
                  )}
                </label>
              )}
            </section>

            <section className="space-y-1.5" aria-label="Variables">
              <span className="text-xs font-medium text-muted">Variables</span>
              {draft.vars.length === 0 ? (
                <p className="text-xs text-faint">
                  Values you reuse, written as <code className="font-mono">{"{{name}}"}</code> in the body or headers.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {draft.vars.map((v, i) => (
                    <li key={i} className="space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <input
                          ref={(el) => {
                            if (el) varRefs.current.set(i, el);
                            else varRefs.current.delete(i);
                          }}
                          className="field h-8 w-2/5 font-mono text-xs"
                          aria-label={`Variable ${i + 1} name`}
                          placeholder="name"
                          value={v.name}
                          onChange={(e) => patch({ vars: draft.vars.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                        />
                        <input
                          className="field h-8 min-w-0 flex-1 font-mono text-xs"
                          aria-label={`Value of ${v.name || `variable ${i + 1}`}`}
                          placeholder="value"
                          value={v.value}
                          onChange={(e) => patch({ vars: draft.vars.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })}
                        />
                        <IconButton
                          icon="x"
                          size={14}
                          label={`Remove ${v.name || "variable"}`}
                          className="h-8 w-8 shrink-0"
                          onClick={() => patch({ vars: draft.vars.filter((_, j) => j !== i) })}
                        />
                      </div>
                      {isBuiltin(v.name.trim()) && (
                        <p className="text-[11px] text-warning">{`{{${v.name.trim()}}}`} is built in, so this variable is ignored.</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <Button size="sm" variant="ghost" icon="plus" onClick={() => addVar()}>
                Add variable
              </Button>
            </section>
          </div>

          <section className="flex flex-wrap items-start gap-x-6 gap-y-3 border-t border-border pt-4" aria-label="Sending">
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-muted">Messages</span>
              <NumberInput
                min={1}
                max={MAX_COUNT}
                className="field h-9 w-28 tabular-nums"
                value={draft.count}
                parse={(raw) => clampCount(Number(raw))}
                onValue={(count) => patch({ count })}
              />
            </label>
            <label className="block space-y-1">
              <span className="block text-xs font-medium text-muted">Reply-to</span>
              <input
                className="field h-9 w-56 font-mono"
                value={draft.confirm ? "" : draft.replyTo}
                disabled={draft.confirm}
                onChange={(e) => patch({ replyTo: e.target.value })}
                placeholder={draft.confirm ? "the stream replies" : "none"}
                spellCheck={false}
              />
              {replyError && <span className="block text-xs text-danger">{replyError}</span>}
            </label>
            <div className="flex max-w-sm items-start gap-2 pt-5 text-sm">
              <input
                id="publish-confirm"
                type="checkbox"
                className="mt-1"
                checked={draft.confirm}
                disabled={repliesBlocked && !draft.confirm}
                aria-describedby="publish-confirm-hint"
                onChange={(e) => patch({ confirm: e.target.checked })}
              />
              <div>
                <label htmlFor="publish-confirm" className="text-content">
                  Wait for a stream to store it
                </label>
                <p id="publish-confirm-hint" className="text-xs text-muted">
                  {repliesBlocked
                    ? `${who} can't receive replies, so a stream can't confirm.`
                    : "Shows the stream and sequence number of each message. Fails if no stream stores the subject."}
                </p>
              </div>
            </div>
          </section>
        </Panel>
      </div>

      {/* The cards keep a readable height; in a short or zoomed window the column scrolls. */}
      <div className="flex h-full min-h-0 flex-col gap-4 overflow-auto">
        <Preview
          built={preview.built}
          problem={preview.problem}
          format={draft.format}
          count={clampCount(draft.count)}
          varies={variesPerMessage(draft)}
          size={size}
          maxPayload={info?.maxPayload}
          reply={draft.confirm ? undefined : draft.replyTo.trim() || undefined}
          cli={cli}
          context={profile ? contextName(profile.name) : undefined}
        />
        <Sent
          runs={runs}
          progress={progress}
          onStop={() => running.current && (running.current.stop = true)}
          onClear={() => setRuns([])}
          onLoad={(d) => setDraft(d)}
          onBrowse={(s) => openJetStream({ view: "browser", stream: s })}
        />
      </div>
    </SplitPane>
  );
}

const BODY_PLACEHOLDER: Record<BodyFormat, string> = {
  [BodyFormat.Json]: '{ "id": "{{uuid}}" }',
  [BodyFormat.Text]: "Hello {{seq}}",
  [BodyFormat.Msgpack]: '{ "id": 1, "name": "x" }',
  [BodyFormat.Proto]: '{ "1": 150, "2": "hello" }',
  [BodyFormat.Hex]: "48 65 6c 6c 6f",
  [BodyFormat.Base64]: "SGVsbG8=",
};

/** Turn a failed send into what happened and what to do, in Publisher terms. */
const isTimeout = (e: unknown): boolean =>
  e instanceof NatsStudioError && (e.code === ErrorCode.RequestTimeout || e.code === ErrorCode.Timeout);

/** `unstored`: no stream captures the subject, so none was ever going to answer. */
function explainSend(e: unknown, d: Draft, unstored = false): { summary: string; hint: string; detail?: string } {
  if (e instanceof AckProblem) {
    if (e.ack.kind === "refused") {
      return {
        summary: `The stream refused it: ${e.ack.description}`,
        hint: "Its limits or settings turned the message away. Check the stream in Streams.",
        detail: e.ack.errCode != null ? `JetStream error ${e.ack.errCode}` : undefined,
      };
    }
    return {
      summary: "Something replied, but not a stream",
      hint: "A service answers requests on this subject, so there is no stored message to confirm. Turn off “Wait for a stream” to publish normally.",
      detail: e.ack.preview,
    };
  }
  if (e instanceof DraftError) return { summary: e.message, hint: "Fix the draft and send again." };
  if (d.confirm && e instanceof NatsStudioError && e.code === ErrorCode.NoResponders) {
    return {
      summary: "No stream stores this subject",
      hint: "Nothing could confirm it. Turn off “Wait for a stream” to publish without confirmation, or add the subject to a stream.",
    };
  }
  if (d.confirm && isTimeout(e)) {
    if (unstored) {
      return {
        summary: "No stream stores this subject",
        hint: "A subscriber was there, so the message was delivered, but nothing keeps it. Turn off “Wait for a stream”, or add the subject to a stream.",
      };
    }
    return {
      summary: `No confirmation within ${CONFIRM_TIMEOUT_MS / 1000} s`,
      hint: "The stream didn't answer in time. In a cluster, it may have no leader right now. The message may still have been stored.",
    };
  }
  const x = explainError(e);
  return { summary: x.summary, hint: x.hint, detail: x.detail !== x.summary ? x.detail : undefined };
}

// --- templates --------------------------------------------------------------------------

function TemplateBar({ draft, onLoad }: { draft: Draft; onLoad: (d: Partial<Draft>) => void }): JSX.Element {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const list = useQuery({ queryKey: SAVED_REQUESTS_KEY, queryFn: () => ipc.savedRequests.list() });
  const templates = (list.data?.requests ?? []).filter((r) => r.mode === SavedRequestMode.Publish);
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const loaded = templates.find((t) => t.id === loadedId) ?? null;
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");

  const fields = (): Pick<SavedRequestDto, "subject" | "payload" | "encoding" | "headers" | "format"> => ({
    subject: draft.subject.trim(),
    payload: draft.body,
    encoding: draft.format === BodyFormat.Base64 ? PayloadEncoding.Base64 : PayloadEncoding.Utf8,
    headers: parseHeaderLines(draft.headers).headers,
    format: draft.format,
  });
  const refresh = (): void => void qc.invalidateQueries({ queryKey: SAVED_REQUESTS_KEY });
  const create = useMutation({
    mutationFn: (n: string) => ipc.savedRequests.create({ name: n, mode: SavedRequestMode.Publish, timeoutMs: 0, ...fields() }),
    onSuccess: (dto) => {
      refresh();
      setNaming(false);
      setName("");
      setLoadedId(dto.id);
    },
  });
  const update = useMutation({ mutationFn: (dto: SavedRequestDto) => ipc.savedRequests.update(dto), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: (id: string) => ipc.savedRequests.delete(id),
    onSuccess: () => {
      refresh();
      setLoadedId(null);
    },
  });
  const dirty = loaded !== null && !matchesTemplate(loaded, draft);
  const failure = create.error ?? update.error ?? remove.error;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="w-56">
          <span className="sr-only">Template</span>
          <Select
            value={loadedId ?? ""}
            onChange={(id) => {
              const t = templates.find((r) => r.id === id);
              if (!t) return;
              setLoadedId(t.id);
              onLoad({ subject: t.subject, body: t.payload, headers: headersToRaw(t.headers), format: formatOf(t) });
            }}
            options={templates.map((t) => ({ value: t.id, label: t.name, hint: t.subject }))}
            disabled={templates.length === 0}
            placeholder={templates.length === 0 ? "No saved templates" : "Load a template…"}
          />
        </label>
        {loaded &&
          (dirty ? (
            <Button size="sm" variant="outline" icon="check" disabled={update.isPending} onClick={() => update.mutate({ ...loaded, ...fields() })}>
              Save changes
            </Button>
          ) : (
            <span className="text-xs text-faint">No unsaved changes</span>
          ))}
        {naming ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) create.mutate(name.trim());
            }}
          >
            <input
              className="field h-8 w-44 text-xs"
              autoFocus
              aria-label="Template name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Template name"
              onKeyDown={(e) => e.key === "Escape" && setNaming(false)}
            />
            <Button size="sm" type="submit" disabled={name.trim() === "" || create.isPending}>
              Save
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setNaming(false)}>
              Cancel
            </Button>
          </form>
        ) : (
          <Button size="sm" variant="ghost" icon="plus" onClick={() => setNaming(true)}>
            {loaded ? "Save as new template" : "Save as template"}
          </Button>
        )}
        {loaded && (
          <IconButton
            icon="trash"
            size={15}
            label={`Delete template ${loaded.name}`}
            className="h-8 w-8"
            onClick={() =>
              void confirm({
                title: `Delete the template "${loaded.name}"?`,
                description: "This can't be undone.",
                consequences: ["It disappears here and from Saved Requests. The draft stays as it is."],
                confirmLabel: "Delete template",
                confirmIcon: "trash",
              }).then((ok) => ok && remove.mutate(loaded.id))
            }
          />
        )}
      </div>
      {failure != null && <p className="text-xs text-danger">Couldn't save the template: {explainError(failure).summary}</p>}
    </div>
  );
}

// --- subject facts ------------------------------------------------------------------------

function SubjectFacts(props: {
  error: string | null;
  denied: boolean;
  who: string;
  subject: string;
  jetstream: boolean;
  streamsState: "ok" | "error" | "loading";
  stream?: string;
  confirm: boolean;
  onBrowse: (stream: string) => void;
}): JSX.Element | null {
  if (props.error) return <Fact tone="danger" icon="alert">{props.error}</Fact>;
  const facts: ReactNode[] = [];
  if (props.denied) {
    facts.push(
      <Fact key="perm" tone="danger" icon="lock">
        {props.who} may not publish to <code className="font-mono">{props.subject}</code>: the server will refuse it.
      </Fact>,
    );
  }
  if (props.jetstream && props.streamsState === "ok") {
    facts.push(
      props.stream ? (
        <Fact key="stream" tone="positive" icon="database">
          Stored by stream <span className="font-medium">{props.stream}</span>
          <button type="button" className="ml-2 text-accent hover:underline" onClick={() => props.onBrowse(props.stream!)}>
            Browse
          </button>
        </Fact>
      ) : (
        <Fact key="stream" tone={props.confirm ? "warning" : "muted"} icon="signal">
          {props.confirm
            ? "No stream stores this subject, so nothing can confirm it."
            : "No stream stores this subject: only subscribers listening right now receive it."}
        </Fact>
      ),
    );
  } else if (props.jetstream && props.streamsState === "error") {
    facts.push(
      <Fact key="stream" tone="muted" icon="info">
        Can't tell whether a stream stores it: listing streams failed (see Streams for why).
      </Fact>,
    );
  }
  return facts.length > 0 ? <div className="space-y-1">{facts}</div> : null;
}

function Fact(props: { tone: "danger" | "warning" | "positive" | "muted"; icon: string; children: ReactNode }): JSX.Element {
  const color = { danger: "text-danger", warning: "text-warning", positive: "text-positive", muted: "text-faint" }[props.tone];
  return (
    <p className={cx("flex items-start gap-1.5 text-xs", props.tone === "muted" ? "text-muted" : color)}>
      <Icon name={props.icon} size={14} className={cx("mt-px shrink-0", color)} />
      <span className="min-w-0">{props.children}</span>
    </p>
  );
}

// --- body helpers -------------------------------------------------------------------------

function JsonStatus({ check, onJump }: { check: JsonCheck | null; onJump: (line: number, column: number) => void }): JSX.Element | null {
  if (!check) return null;
  if (check.ok) {
    return (
      <span className="flex items-center gap-1 text-xs text-positive">
        <Icon name="check" size={13} />
        Valid JSON
      </span>
    );
  }
  const at = check.line != null && check.column != null ? { line: check.line, column: check.column } : null;
  return (
    <span className="flex min-w-0 items-center text-xs text-warning" role="status">
      <Icon name="alert" size={13} className="mr-1 shrink-0" />
      {at ? (
        <button type="button" className="shrink-0 font-medium underline decoration-dotted underline-offset-2" onClick={() => onJump(at.line, at.column)}>
          Line {at.line}, column {at.column}
        </button>
      ) : null}
      <span className="min-w-0 truncate whitespace-pre" title={check.message}>
        {at ? `: ${check.message}` : check.message}
      </span>
    </span>
  );
}

function Placeholders(props: {
  vars: Draft["vars"];
  missing: string[];
  onInsert: (text: string) => void;
  onDefine: (name: string) => void;
}): JSX.Element {
  const own = props.vars.map((v) => v.name.trim()).filter((n) => n !== "" && !isBuiltin(n));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-muted">Insert</span>
        {BUILTINS.map((b) => (
          <Chip key={b.name} title={`${b.about}. New in every message, the same everywhere within one.`} onClick={() => props.onInsert(`{{${b.name}}}`)}>
            {`{{${b.name}}}`}
          </Chip>
        ))}
        {own.map((n) => (
          <Chip key={`v-${n}`} title="Your variable" onClick={() => props.onInsert(`{{${n}}}`)}>
            {`{{${n}}}`}
          </Chip>
        ))}
      </div>
      {props.missing.map((n) => (
        <p key={n} className="flex flex-wrap items-center gap-1.5 text-xs text-warning">
          <Icon name="alert" size={13} />
          <code className="font-mono">{`{{${n}}}`}</code> isn't defined, so it's sent as nothing.
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => props.onDefine(n)}>
            Add it as a variable
          </button>
        </p>
      ))}
    </div>
  );
}

function Chip({ children, title, onClick }: { children: ReactNode; title: string; onClick: () => void }): JSX.Element {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-content hover:border-accent/50 hover:text-accent"
    >
      {children}
    </button>
  );
}

// --- preview --------------------------------------------------------------------------------

function Preview(props: {
  built: BuiltMessage | null;
  problem: string | null;
  format: BodyFormat;
  count: number;
  varies: boolean;
  size: number;
  maxPayload?: number;
  reply?: string;
  cli: string | null;
  context?: string;
}): JSX.Element {
  const m = props.built;
  const limit = props.maxPayload && props.maxPayload > 0 ? props.maxPayload : undefined;
  const body = m ? payloadText(m, props.format) : "";
  return (
    <Panel className="flex max-h-[58%] min-h-[7rem] shrink-0 flex-col p-0">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium text-content">{props.count > 1 ? "Message 1 as sent" : "Message as sent"}</h2>
        {m && <span className="text-xs tabular-nums text-muted">{fmtBytes(props.size)}</span>}
        <span className="flex-1" />
        {props.cli && (
          <span className="flex items-center gap-1 text-xs text-muted">
            nats pub
            <CopyButton text={props.cli} label="Copy as a nats pub command" />
          </span>
        )}
      </div>
      {/* The notes sit under the message and scroll with it, so a short card shows the message first. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        <div className="shrink-0 px-3 py-2.5 font-mono text-xs leading-relaxed">
          {props.problem || !m ? (
            <p className="flex items-start gap-1.5 font-sans text-danger">
              <Icon name="alert" size={14} className="mt-px shrink-0" />
              <span>
                {props.problem ?? "Nothing to send yet."}
                <span className="block text-muted">Publish stays off until this is fixed.</span>
              </span>
            </p>
          ) : (
            <>
              <p className="break-all text-content">
                <span className="text-faint">subject </span>
                {m.subject}
                {props.reply && (
                  <>
                    <span className="text-faint"> reply </span>
                    {props.reply}
                  </>
                )}
              </p>
              {m.headers.map((h, i) => (
                <p key={`${h.name}-${i}`} className="break-all">
                  <span className="text-muted">{h.name}:</span> <span className="text-content">{h.value}</span>
                  {m.added.includes(h.name) && (
                    <span className="ml-2 font-sans">
                      <Badge>added by Studio</Badge>
                    </span>
                  )}
                </p>
              ))}
              <pre className={cx("mt-2 whitespace-pre-wrap break-all border-t border-border pt-2", body === "" ? "text-faint" : "text-content")}>
                {body === "" ? "(empty body)" : body}
              </pre>
            </>
          )}
        </div>
        {m && !props.problem && (
          <div className="mt-auto shrink-0 space-y-0.5 border-t border-border px-3 py-1.5 text-[11px] text-muted">
            <p className="tabular-nums">
              Body {fmtBytes(m.bytes.length)}
              {m.headerBytes > 0 && ` + headers ${fmtBytes(m.headerBytes)}`}
              {limit && (
                <span className={props.size > limit ? "text-danger" : undefined}>
                  {props.size > limit ? `: over this server's limit of ${fmtBytes(limit)}` : ` of ${fmtBytes(limit)} allowed`}
                </span>
              )}
              <InfoTip text="NATS counts the headers and the body against the server's max_payload (from the INFO it sent on connect)." />
            </p>
            {props.varies && <p>Placeholders get new values in every message; this is message 1.</p>}
            {props.cli && props.context && (
              <p>
                The command uses the <code className="font-mono">{props.context}</code> context: save it from Connections.
              </p>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

function payloadText(m: BuiltMessage, format: BodyFormat): string {
  if (m.text === undefined) return hexdump(m.bytes);
  if (format === BodyFormat.Json) return prettifyJson(m.text) ?? m.text;
  return m.text;
}

// --- sent -------------------------------------------------------------------------------------

function Sent(props: {
  runs: Run[];
  progress: { sent: number; total: number } | null;
  onStop: () => void;
  onClear: () => void;
  onLoad: (d: Draft) => void;
  onBrowse: (stream: string) => void;
}): JSX.Element {
  return (
    <Panel className="flex min-h-[5.5rem] flex-1 flex-col p-0">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h2 className="text-sm font-medium text-content">Sent</h2>
        {props.runs.length > 0 && <span className="text-xs tabular-nums text-muted">{props.runs.length}</span>}
        <span className="flex-1" />
        {props.runs.length > 0 && (
          <Button size="sm" variant="ghost" onClick={props.onClear}>
            Clear
          </Button>
        )}
      </div>
      {props.progress && (
        <div className="space-y-1.5 border-b border-border px-3 py-2.5 text-xs" role="status">
          <div className="flex items-center gap-2">
            <span className="text-content">
              Sending {props.progress.sent.toLocaleString()} of {props.progress.total.toLocaleString()}
            </span>
            <span className="flex-1" />
            <Button size="sm" variant="outline" onClick={props.onStop}>
              Stop
            </Button>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full bg-accent transition-[width]" style={{ width: `${(props.progress.sent / props.progress.total) * 100}%` }} />
          </div>
        </div>
      )}
      {props.runs.length === 0 && !props.progress ? (
        <p className="p-4 text-xs text-muted">
          Nothing sent yet. <kbd className="rounded border border-border px-1 font-mono text-[10px]">{MOD} ↵</kbd> publishes from anywhere in the form.
        </p>
      ) : (
        <ol className="min-h-0 flex-1 overflow-auto" role="log" aria-label="Sent messages">
          {props.runs.map((r) => (
            <RunRow key={r.id} run={r} onLoad={() => props.onLoad(r.draft)} onBrowse={props.onBrowse} />
          ))}
        </ol>
      )}
    </Panel>
  );
}

function RunRow({ run, onLoad, onBrowse }: { run: Run; onLoad: () => void; onBrowse: (stream: string) => void }): JSX.Element {
  const times = useTimeFormat();
  const icon = run.outcome === "failed" ? "alert" : run.outcome === "stopped" ? "x" : "check";
  const color = run.outcome === "failed" ? "text-danger" : run.outcome === "stopped" ? "text-muted" : "text-positive";
  return (
    <li className="border-b border-border/60 px-3 py-2.5 text-xs last:border-0">
      <div className="flex items-center gap-2">
        <Icon name={icon} size={14} className={cx("shrink-0", color)} />
        <span className="min-w-0 flex-1 truncate font-mono text-content" title={run.draft.subject.trim()}>
          {run.draft.subject.trim()}
        </span>
        <time className="shrink-0 tabular-nums text-faint" dateTime={run.at.toISOString()}>
          {times.clock(run.at)}
        </time>
      </div>
      <p className={cx("mt-0.5 pl-[22px]", run.outcome === "failed" ? "text-danger" : "text-muted")}>{summary(run)}</p>
      {run.error && (
        <div className="mt-1 space-y-1 pl-[22px]">
          <p className="text-muted">{run.error.hint}</p>
          {run.error.detail && (
            <details>
              <summary className="cursor-pointer text-faint">Details</summary>
              <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-[11px] text-muted">{run.error.detail}</pre>
            </details>
          )}
        </div>
      )}
      <div className="mt-1 flex gap-3 pl-[22px]">
        <button type="button" className="text-accent hover:underline" onClick={onLoad}>
          Load into the form
        </button>
        {run.stored && (
          <button type="button" className="text-accent hover:underline" onClick={() => onBrowse(run.stored!.stream)}>
            Browse {run.stored.stream}
          </button>
        )}
      </div>
    </li>
  );
}

function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
}

/** One line on what a send did. */
function summary(r: Run): string {
  const n = (x: number): string => x.toLocaleString();
  const rate = r.sent > 1 && r.ms > 0 ? ` · ${n(Math.round((r.sent / r.ms) * 1000))}/s` : "";
  const seqs = (s: Stored): string => (s.first === s.last ? `#${n(s.first)}` : `#${n(s.first)}–#${n(s.last)}`);
  const dups = (s: Stored): string => (s.duplicates > 0 ? ` (${n(s.duplicates)} already stored: duplicates)` : "");
  switch (r.outcome) {
    case "published":
      return r.total === 1 ? `Published · ${fmtBytes(r.bytes)} · ${fmtMs(r.ms)}` : `Published ${n(r.total)} messages in ${fmtMs(r.ms)}${rate}`;
    case "stored":
      return `Stored in ${r.stored!.stream} as ${seqs(r.stored!)}${dups(r.stored!)} · ${fmtMs(r.ms)}${rate}`;
    case "stopped":
      return `Stopped after ${n(r.sent)} of ${n(r.total)}${r.stored ? `, stored as ${seqs(r.stored)}` : ""} · ${fmtMs(r.ms)}`;
    default:
      return `${r.error?.summary ?? "Failed"}${r.total > 1 ? ` (after ${n(r.sent)} of ${n(r.total)} sent)` : ""}`;
  }
}
