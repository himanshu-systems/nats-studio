import { useEffect, useMemo, useRef, useState, type JSX } from "react";
import { ipc, PayloadEncoding, type MessageView } from "@bindings";
import { useAccess } from "../../lib/access";
import { rowWindow, useCoalesced } from "../../lib/messageBuffer";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Button, Badge, EmptyState, cx } from "../../components/ui";
import { Select } from "../../components/Select";
import { ErrorNote } from "../../components/ErrorNote";
import { useConfirm } from "../../components/ConfirmDialog";
import { SubjectInput } from "../../components/SubjectInput";
import { subjectError } from "../../lib/subjectMatch";
import { rememberSubject } from "../../lib/subjectSuggest";
import { errorMessage, fmtBytes, FlashBadge, MessageMeta, PayloadView, useFlash } from "./message";
import { plural } from "../../lib/words";

/** One recorded message: the decoded view plus its arrival offset (ms) from
 *  the moment recording started. Exactly what gets written to / read from disk. */
interface SessionMessage {
  message: MessageView;
  receivedAtMs: number;
}

/** A saved/loaded session file. */
interface RecordedSession {
  subject: string;
  createdAt: string;
  messages: SessionMessage[];
}

/** A recording stops by itself here: much past this it would take the window down. */
const MAX_RECORDED = 20_000;
const MAX_RECORDED_BYTES = 64 * 1024 * 1024;
/** Rows drawn at once; the slider and the filter reach the rest. */
const MAX_ROWS = 500;

type Speed = 1 | 2 | 5 | "instant";
const SPEED_OPTIONS = [
  { value: "1", label: "1x" },
  { value: "2", label: "2x" },
  { value: "5", label: "5x" },
  { value: "instant", label: "Instant" },
];

/** The parts of a recorded message the page cannot do without. */
function isRecorded(entry: unknown): boolean {
  const m = (entry as Partial<SessionMessage> | null)?.message;
  return typeof m?.subject === "string" && typeof m.payloadBase64 === "string" && typeof m.preview === "string" && Array.isArray(m.headers);
}

function sanitizeForFilename(s: string): string {
  return s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60) || "session";
}

/** JSON -> Blob download via a synthetic anchor (same pattern as the Object
 *  Store's base64 download, just with a JSON string instead of raw bytes). */
function downloadJson(filename: string, data: unknown): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SessionRecorderView(): JSX.Element {
  return <RequireConnection>{(connId) => <SessionRecorder connId={connId} />}</RequireConnection>;
}

function SessionRecorder({ connId }: { connId: string }): JSX.Element {
  const confirm = useConfirm();
  const { readBlocked, writeBlocked } = useAccess(connId);

  // --- recording -----------------------------------------------------------
  const [subject, setSubject] = useState("events.>");
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  // Stop and Start-recording swap in the same toolbar slot, so a reflexive
  // second click right after Stop can land on the fresh Start button and
  // immediately re-open the "unsaved session" prompt. Briefly disable it so
  // that click has nowhere to land.
  // ponytail: fixed cooldown window, not real click-intent detection — bump
  // the delay if reports of this keep coming in.
  const [justStopped, setJustStopped] = useState(false);
  const [subId, setSubId] = useState<string | null>(null);
  const [buffer, setBuffer] = useState<SessionMessage[]>([]);
  const [recordError, setRecordError] = useState<string | null>(null);
  const startRef = useRef(0);
  const subIdRef = useRef<string | null>(null);
  subIdRef.current = subId;
  // Arrivals go here; the screen catches up a few times a second.
  const recorded = useRef<SessionMessage[]>([]);
  const recordedBytes = useRef(0);
  const full = useRef(false);
  const [stoppedFull, setStoppedFull] = useState(false);
  const [missed, setMissed] = useState(0);
  const publish = useCoalesced(() => setBuffer(recorded.current.slice()), 200);
  const stopRef = useRef<() => void>(() => {});

  // Tear down a live subscription if the view unmounts mid-recording.
  useEffect(() => () => { if (subIdRef.current) void ipc.pubsub.unsubscribe(subIdRef.current); }, []);

  // --- the session available for saving / replay ----------------------------
  const [session, setSession] = useState<RecordedSession | null>(null);
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [saved, flashSaved] = useFlash();
  const [republishFlash, flashRepublish] = useFlash();
  const [republishError, setRepublishError] = useState<unknown>(null);

  // The server takes "a.>.b" without complaint, and then nothing ever matches it.
  const problem = subject.trim() === "" ? null : subjectError(subject.trim());

  const startRecording = async (): Promise<void> => {
    const subj = subject.trim();
    if (subj === "" || subjectError(subj) !== null || recording || starting) return;
    setStarting(true);
    try {
      if (dirty) {
        const ok = await confirm({
          title: "Start a new recording?",
          description: `The current session isn't saved yet. ${plural(session?.messages.length ?? 0, "message")} will be lost.`,
          consequences: ["The unsaved session will be discarded."],
          confirmLabel: "Start recording",
          confirmIcon: "signal",
        });
        if (!ok) return;
      }
      setRecordError(null);
      recorded.current = [];
      recordedBytes.current = 0;
      full.current = false;
      setStoppedFull(false);
      setMissed(0);
      setBuffer([]);
      setSession(null);
      setDirty(false);
      startRef.current = Date.now();
      const handle = await ipc.pubsub.subscribe({ connectionId: connId, subject: subj }, (event) => {
        if (event.kind === "message") {
          if (full.current) return;
          recorded.current.push({ message: event.data, receivedAtMs: Date.now() - startRef.current });
          recordedBytes.current += event.data.size;
          if (recorded.current.length >= MAX_RECORDED || recordedBytes.current >= MAX_RECORDED_BYTES) {
            full.current = true;
            setStoppedFull(true);
            stopRef.current();
          } else {
            publish();
          }
        } else if (event.kind === "skipped") {
          if (!full.current) setMissed((n) => n + event.data);
        } else if (event.kind === "error") {
          setRecordError(`${event.data.code}: ${event.data.message}`);
        }
      });
      // Full before the subscription's id even came back.
      rememberSubject(subj);
      if (full.current) return void ipc.pubsub.unsubscribe(handle.subscriptionId);
      setSubId(handle.subscriptionId);
      setRecording(true);
    } catch (e) {
      setRecordError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  const stopRecording = (): void => {
    if (subIdRef.current) void ipc.pubsub.unsubscribe(subIdRef.current);
    subIdRef.current = null;
    setSubId(null);
    setRecording(false);
    const messages = recorded.current.slice();
    setBuffer(messages);
    setSession({ subject: subject.trim(), createdAt: new Date().toISOString(), messages });
    setDirty(messages.length > 0);
    setJustStopped(true);
    window.setTimeout(() => setJustStopped(false), 600);
  };
  stopRef.current = stopRecording;

  const saveSession = (): void => {
    if (!session) return;
    const name = `session-${sanitizeForFilename(session.subject)}-${Date.now()}.json`;
    downloadJson(name, session);
    flashSaved(`Downloaded ${name}`);
    setDirty(false);
  };

  const loadSession = async (file: File): Promise<void> => {
    if (dirty) {
      const ok = await confirm({
        title: "Load a different session?",
        description: `The current session isn't saved yet. ${plural(session?.messages.length ?? 0, "message")} will be lost.`,
        consequences: ["The unsaved session will be discarded."],
        confirmLabel: "Load session",
        confirmIcon: "inbox",
      });
      if (!ok) return;
    }
    setLoadError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as Partial<RecordedSession>;
        if (!Array.isArray(parsed.messages) || !parsed.messages.every(isRecorded)) {
          throw new Error('Not a session file: it needs a "messages" list of recorded messages.');
        }
        setSession({
          subject: typeof parsed.subject === "string" ? parsed.subject : "",
          createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
          messages: parsed.messages as SessionMessage[],
        });
        setDirty(false);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    };
    reader.onerror = () => setLoadError("Failed to read the file.");
    reader.readAsText(file);
  };

  // --- replay ---------------------------------------------------------------
  const [filterText, setFilterText] = useState("");
  const [filterExact, setFilterExact] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [replayError, setReplayError] = useState<unknown>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const genRef = useRef(0);
  // The last message playback published, so resuming doesn't send it twice.
  const sentRef = useRef(-1);
  const speedRef = useRef(speed);
  speedRef.current = speed;

  const filtered = useMemo((): SessionMessage[] => {
    const messages = session?.messages ?? (recording ? buffer : []);
    const needle = filterText.trim();
    if (needle === "") return messages;
    return messages.filter((m) =>
      filterExact ? m.message.subject === needle : m.message.subject.includes(needle),
    );
  }, [session, recording, buffer, filterText, filterExact]);

  const pause = (): void => {
    cancelRef.current?.();
    cancelRef.current = null;
    genRef.current += 1;
    // An instant replay doesn't repaint for every message: show where it got to.
    if (sentRef.current >= 0) setIdx(sentRef.current);
    setPlaying(false);
  };

  const seekTo = (i: number): void => {
    pause();
    sentRef.current = -1;
    setIdx(i);
  };

  // Reset the playhead whenever the session or the filter changes underneath it.
  useEffect(() => {
    seekTo(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, filterText, filterExact]);

  // Stop playback, and its timer, if the view unmounts.
  useEffect(
    () => () => {
      genRef.current += 1;
      cancelRef.current?.();
    },
    [],
  );

  const sleep = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      const id = window.setTimeout(() => resolve(true), ms);
      cancelRef.current = () => {
        window.clearTimeout(id);
        resolve(false);
      };
    });

  const publishOne = (m: MessageView): Promise<void> =>
    ipc.pubsub
      .publish({
        connectionId: connId,
        subject: m.subject,
        payload: m.payloadBase64,
        encoding: PayloadEncoding.Base64,
        headers: m.headers,
        reply: m.reply,
      })
      .catch((e: unknown) => setReplayError(e));

  /** Republish a single selected message immediately (no confirmation needed —
   *  it's one message, not a whole session, so the risk is low). */
  const republishOne = (m: MessageView): void => {
    setRepublishError(null);
    ipc.pubsub
      .publish({
        connectionId: connId,
        subject: m.subject,
        payload: m.payloadBase64,
        encoding: PayloadEncoding.Base64,
        headers: m.headers,
        reply: m.reply,
      })
      .then(() => flashRepublish(`Published to ${m.subject}`))
      .catch((e: unknown) => setRepublishError(e));
  };

  const runPlayback = async (startIdx: number): Promise<void> => {
    const list = filtered;
    if (list.length === 0) return;
    const gen = ++genRef.current;
    setReplayError(null);
    setPlaying(true);
    let i = startIdx;
    let painted = -Infinity;
    while (i < list.length) {
      if (genRef.current !== gen) return;
      const cur = list[i]!;
      const began = performance.now();
      sentRef.current = i;
      // Repainting for every message would make a long instant replay crawl.
      if (speedRef.current !== "instant" || began - painted > 80) {
        painted = began;
        setIdx(i);
      }
      // One at a time: publishes made together can reach the server out of order.
      await publishOne(cur.message);
      if (genRef.current !== gen) return;
      const next = list[i + 1];
      if (!next) break;
      const rate = speedRef.current;
      if (rate !== "instant") {
        // The recorded gap, less what the publish itself took.
        const delayMs = Math.max(0, (next.receivedAtMs - cur.receivedAtMs) / rate - (performance.now() - began));
        const completed = await sleep(delayMs);
        if (!completed || genRef.current !== gen) return;
      }
      i += 1;
    }
    if (genRef.current !== gen) return;
    setIdx(sentRef.current);
    setPlaying(false);
  };

  const play = async (): Promise<void> => {
    if (filtered.length === 0 || playing) return;
    // From the chosen message, or the one after the last sent; then start over.
    const start = sentRef.current !== idx ? Math.min(idx, filtered.length - 1) : idx + 1 < filtered.length ? idx + 1 : 0;
    const count = start === 0 ? plural(filtered.length, "message") : `${filtered.length - start} of ${plural(filtered.length, "message")}, from number ${start + 1},`;
    const ok = await confirm({
      title: "Replay this session?",
      description: `${count} will be republished to the connected server${speed === "instant" ? ", instantly" : ` at ${speed}x speed`}.`,
      consequences: ["Anything subscribed to these subjects right now will receive them again."],
      confirmLabel: "Replay",
      confirmIcon: "replay",
      danger: false,
    });
    if (!ok) return;
    void runPlayback(start);
  };

  const current = filtered[Math.min(idx, Math.max(filtered.length - 1, 0))] ?? null;
  // While recording the newest are what matter; after it, those around the playhead.
  const rows = rowWindow(filtered.length, recording ? filtered.length : idx, MAX_ROWS);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void startRecording();
        }}
        className="space-y-2 border-b border-border bg-surface px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <SubjectInput
            connId={connId}
            className="max-w-[16em]"
            value={subject}
            onChange={setSubject}
            placeholder="events.>"
            aria-label="Subject to record"
            disabled={recording}
          />
          {!recording ? (
            <Button type="submit" icon="signal" disabled={subject.trim() === "" || problem !== null || starting || justStopped || !!readBlocked} title={readBlocked}>
              {starting ? "Starting…" : "Start recording"}
            </Button>
          ) : (
            <Button type="button" variant="danger" icon="x" onClick={stopRecording}>
              Stop
            </Button>
          )}
          {recording && <Badge tone="positive">{buffer.length} captured</Badge>}
          {missed > 0 && <Badge tone="warning">{missed.toLocaleString()} missed: they arrived too fast</Badge>}
          {session && !recording && (
            <>
              <Badge tone={dirty ? "warning" : "neutral"}>
                {plural(session.messages.length, "message")}{dirty ? ", unsaved" : ""}
              </Badge>
              <Button type="button" size="sm" variant="outline" icon="archive" onClick={saveSession}>
                Save session
              </Button>
              <FlashBadge message={saved} />
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadSession(f);
              e.target.value = "";
            }}
          />
          <Button type="button" size="sm" variant="outline" icon="inbox" onClick={() => fileRef.current?.click()}>
            Load session
          </Button>
        </div>
        {stoppedFull && (
          <p role="status" className="text-xs text-warning">
            Recording stopped by itself: one holds up to {MAX_RECORDED.toLocaleString()} messages or{" "}
            {MAX_RECORDED_BYTES / 1024 / 1024} MB. Save it, then start another.
          </p>
        )}
        {!recording && problem && <p className="text-xs text-danger">{problem}</p>}
        {recordError && <p className="text-xs text-danger">{recordError}</p>}
        {loadError && <p className="text-xs text-danger">{loadError}</p>}
      </form>

      {session === null && !recording ? (
        <EmptyState title="No session loaded">
          Record live messages above, or load a previously saved session to replay it.
        </EmptyState>
      ) : (
        <>
          <div className="space-y-2 border-b border-border px-4 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="field max-w-[14em]"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter by subject…"
              />
              <label className="flex items-center gap-1.5 text-xs text-muted">
                <input type="checkbox" checked={filterExact} onChange={(e) => setFilterExact(e.target.checked)} />
                Exact match
              </label>
              <Select
                className="w-[7em]"
                searchable={false}
                value={String(speed)}
                onChange={(v) => setSpeed(v === "instant" ? "instant" : (Number(v) as Speed))}
                options={SPEED_OPTIONS}
              />
              {!playing ? (
                <Button
                  size="sm"
                  icon="signal"
                  onClick={() => void play()}
                  disabled={filtered.length === 0 || recording || !!writeBlocked}
                  title={writeBlocked}
                >
                  Play
                </Button>
              ) : (
                <Button size="sm" variant="outline" icon="clock" onClick={pause}>
                  Pause
                </Button>
              )}
              <Badge tone="neutral">
                {Math.min(idx + 1, filtered.length)} / {filtered.length}
              </Badge>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0, filtered.length - 1)}
              value={Math.min(idx, Math.max(0, filtered.length - 1))}
              onChange={(e) => seekTo(Number(e.target.value))}
              disabled={filtered.length === 0}
              className="w-full accent-accent"
            />
            {replayError !== null && <ErrorNote error={replayError} />}
          </div>

          <SplitPane id="sessions" className="min-h-0 flex-1 overflow-hidden" initial={50} min={20} max={80}>
            <ul className="min-h-0 overflow-auto">
              {filtered.length === 0 && (
                <li className="p-4 text-xs text-muted">
                  {recording
                    ? "Waiting for messages on this subject…"
                    : session && session.messages.length === 0
                      ? "No messages were captured: nothing was published to this subject during the recording."
                      : "No messages match this filter."}
                </li>
              )}
              {rows.from > 0 && (
                <li className="px-4 py-1.5 text-2xs text-muted">
                  {rows.from.toLocaleString()} earlier. Move the slider or filter to reach them.
                </li>
              )}
              {filtered.slice(rows.from, rows.to).map((m, n) => {
                const i = rows.from + n;
                return (
                  <li key={`${m.message.subject}-${m.receivedAtMs}-${i}`}>
                    <button
                      type="button"
                      onClick={() => seekTo(i)}
                      className={cx(
                        "block w-full border-b border-border/60 px-4 py-2 text-left transition-colors hover:bg-surface-2",
                        i === idx && "bg-surface-2",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-content">{m.message.subject}</span>
                        <span className="flex shrink-0 items-center gap-2 text-2xs text-faint">
                          <span className="tabular-nums">+{(m.receivedAtMs / 1000).toFixed(2)}s</span>
                          <span className="tabular-nums">{fmtBytes(m.message.size)}</span>
                        </span>
                      </div>
                      <div className="truncate font-mono text-xs text-muted">{m.message.preview.slice(0, 100)}</div>
                    </button>
                  </li>
                );
              })}
              {rows.to < filtered.length && (
                <li className="px-4 py-1.5 text-2xs text-muted">{(filtered.length - rows.to).toLocaleString()} later.</li>
              )}
            </ul>

            <div className="min-h-0 overflow-auto p-4">
              {current ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      icon="replay"
                      onClick={() => republishOne(current.message)}
                      disabled={recording || !!writeBlocked}
                      title={writeBlocked}
                    >
                      Republish
                    </Button>
                    <FlashBadge message={republishFlash} />
                  </div>
                  {republishError !== null && <ErrorNote error={republishError} />}
                  <MessageMeta view={current.message} />
                  <PayloadView view={current.message} />
                </div>
              ) : (
                <div className="flex h-full items-center justify-center">
                  <p className="text-sm text-muted">Select a message to inspect its payload and headers.</p>
                </div>
              )}
            </div>
          </SplitPane>
        </>
      )}
    </div>
  );
}
