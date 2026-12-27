import { useEffect, useRef, useState, type JSX } from "react";
import { useMutation } from "@tanstack/react-query";
import { ipc, PayloadEncoding, type MessageView, type SubStreamEvent } from "@bindings";
import { keepNewest, useCoalesced } from "../../lib/messageBuffer";
import { useUiStore } from "../../lib/uiStore";
import { useAccess } from "../../lib/access";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Button, Badge, Panel, SectionLabel, cx } from "../../components/ui";
import { Subject } from "../../components/Subject";
import { plural } from "../../lib/words";
import { Icon } from "../../components/Icon";
import { ErrorNote } from "../../components/ErrorNote";
import { SubjectInput } from "../../components/SubjectInput";
import { rememberSubject } from "../../lib/subjectSuggest";
import { RecentInput } from "../../components/RecentInput";
import { subjectError } from "../../lib/subjectMatch";
import { remember } from "../../lib/recents";
import {
  errorMessage,
  exportMessages,
  FlashBadge,
  fmtBytes,
  MessageMeta,
  parseHeaders,
  PayloadView,
  PUBLISH_CONFIRM_MS,
  useFlash,
} from "./message";

const MAX_MESSAGES = 1000;
/** Payload kept at most: a thousand big messages would take the window down. */
const MAX_BYTES = 32 * 1024 * 1024;

interface ActiveSub {
  /** Server-side subscription id (for unsubscribe). */
  id: string;
  /** Client-side id used to tag this subscription's messages. */
  cid: string;
  subject: string;
}

/** A received message tagged with the client-side id of the subscription it came from. */
interface Tagged {
  cid: string;
  view: MessageView;
}

export function LiveTailView(): JSX.Element {
  return <RequireConnection needsRead>{(connId) => <LiveTail connId={connId} />}</RequireConnection>;
}

function LiveTail({ connId }: { connId: string }): JSX.Element {
  const { writeBlocked } = useAccess(connId);
  const [subject, setSubject] = useState("demo.>");
  const [queueGroup, setQueueGroup] = useState("");
  const [subs, setSubs] = useState<ActiveSub[]>([]);
  const [messages, setMessages] = useState<Tagged[]>([]);
  const [selected, setSelected] = useState<MessageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [paused, setPaused] = useState(false);
  // null = show all subscriptions; otherwise a subscription's client id.
  const [filter, setFilter] = useState<string | null>(null);
  const [downloaded, flash] = useFlash();

  // Another view (e.g. a push consumer in Consumer Lab) asked us to watch a
  // specific subject — pre-fill the input and hand the request back.
  const tailSubject = useUiStore((s) => s.tailSubject);
  const tailQueueGroup = useUiStore((s) => s.tailQueueGroup);
  const clearTailSubject = useUiStore((s) => s.clearTailSubject);
  useEffect(() => {
    if (tailSubject === null) return;
    setSubject(tailSubject);
    // A push consumer with a deliver group sends nothing to plain subscribers.
    setQueueGroup(tailQueueGroup ?? "");
    clearTailSubject();
  }, [tailSubject, tailQueueGroup, clearTailSubject]);

  const groupBlocked = !!writeBlocked && queueGroup.trim() !== "";
  // The server takes "a.>.b" without complaint, and then nothing ever matches it.
  const problem = subject.trim() === "" ? null : subjectError(subject.trim());

  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const subsRef = useRef<ActiveSub[]>([]);
  subsRef.current = subs;

  const shown = filter === null ? messages : messages.filter((m) => m.cid === filter);
  const countFor = (cid: string): number => messages.reduce((n, m) => n + (m.cid === cid ? 1 : 0), 0);

  // Auto-select the newest visible message when nothing is selected.
  useEffect(() => {
    setSelected((cur) => cur ?? shown[0]?.view ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, filter]);

  // Tear down every subscription when leaving the view / switching connection.
  useEffect(
    () => () => {
      for (const s of subsRef.current) void ipc.pubsub.unsubscribe(s.id);
    },
    [],
  );

  const [skipped, setSkipped] = useState(0);
  // Arrivals are collected and shown together, a few times a second.
  const arrived = useRef<{ cid: string; view: MessageView }[]>([]);
  const show = useCoalesced(() => {
    const batch = arrived.current.splice(0).reverse();
    setMessages((prev) => keepNewest([...batch, ...prev], (m) => m.view.size, MAX_MESSAGES, MAX_BYTES));
  }, 100);

  const makeOnEvent =
    (cid: string) =>
    (event: SubStreamEvent): void => {
      if (event.kind === "message") {
        if (pausedRef.current) return;
        arrived.current.push({ cid, view: event.data });
        if (arrived.current.length > MAX_MESSAGES * 2) arrived.current.splice(0, MAX_MESSAGES);
        show();
      } else if (event.kind === "skipped") {
        if (!pausedRef.current) setSkipped((n) => n + event.data);
      } else if (event.kind === "error") {
        setError(`${event.data.code}: ${event.data.message}`);
      }
    };

  const startSub = async (): Promise<void> => {
    const subj = subject.trim();
    if (subj === "" || subjectError(subj) !== null) return;
    setError(null);
    setStarting(true);
    const cid = crypto.randomUUID();
    try {
      const handle = await ipc.pubsub.subscribe(
        { connectionId: connId, subject: subj, queueGroup: queueGroup.trim() || undefined },
        makeOnEvent(cid),
      );
      setSubs((prev) => [...prev, { id: handle.subscriptionId, cid, subject: subj }]);
      rememberSubject(subj);
      remember("queueGroup", queueGroup);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  const stopSub = (sub: ActiveSub): void => {
    void ipc.pubsub.unsubscribe(sub.id);
    setSubs((prev) => prev.filter((s) => s.id !== sub.id));
    setFilter((f) => (f === sub.cid ? null : f));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void startSub();
        }}
        className="space-y-2 border-b border-border bg-surface px-4 py-3"
      >
        <div className="flex gap-2">
          <SubjectInput
            connId={connId}
            value={subject}
            onChange={setSubject}
            placeholder="events.>"
            aria-label="Subject to subscribe to"
          />
          <RecentInput
            kind="queueGroup"
            aria-label="Queue group"
            className="max-w-[10em]"
            value={queueGroup}
            onChange={setQueueGroup}
            placeholder="queue group (opt.)"
          />
          <Button type="submit" icon="signal" disabled={starting || subject.trim() === "" || problem !== null || groupBlocked}>
            {starting ? "…" : "Subscribe"}
          </Button>
        </div>
        {problem && <p className="text-xs text-danger">{problem}</p>}
        {groupBlocked && (
          <p className="text-xs text-muted">
            Joining a queue group takes messages away from its other members, which a read-only connection may not do.
            Clear the queue group to watch the subject.
          </p>
        )}
        {error && <p className="text-xs text-danger">{error}</p>}
        {subs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <FilterChip active={filter === null} count={messages.length} onClick={() => setFilter(null)}>
              All
            </FilterChip>
            {subs.map((s) => (
              <FilterChip
                key={s.cid}
                active={filter === s.cid}
                count={countFor(s.cid)}
                onClick={() => setFilter(s.cid)}
                onClose={() => stopSub(s)}
              >
                <Subject value={s.subject} />
              </FilterChip>
            ))}
          </div>
        )}
      </form>

      <div className="flex items-center justify-between border-b border-border px-4 py-1.5">
        <div className="flex items-center gap-2">
          <span className={cx("text-xs", paused ? "text-warning" : "text-muted")}>
            {plural(shown.length, "message")}
            {filter !== null && ` on ${subs.find((s) => s.cid === filter)?.subject ?? ""}`}
            {paused && ", paused"}
          </span>
          {skipped > 0 && (
            <span className="text-2xs text-warning" title="They arrived faster than the window could take them.">
              {skipped.toLocaleString()} not shown
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <FlashBadge message={downloaded} />
          <Button size="sm" variant="ghost" icon={paused ? "signal" : "clock"} onClick={() => setPaused((p) => !p)}>
            {paused ? "Resume" : "Pause"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="inbox"
            onClick={() => flash(`Downloaded ${exportMessages(messages.map((m) => m.view), subject, "json")}`)}
            disabled={messages.length === 0}
          >
            Export JSON
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="inbox"
            onClick={() => flash(`Downloaded ${exportMessages(messages.map((m) => m.view), subject, "csv")}`)}
            disabled={messages.length === 0}
          >
            Export CSV
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon="trash"
            onClick={() => {
              arrived.current = [];
              setMessages([]);
              setSkipped(0);
              setSelected(null);
            }}
            disabled={messages.length === 0}
          >
            Clear
          </Button>
        </div>
      </div>

      <SplitPane id="livetail" className="min-h-0 flex-1" initial={50} min={20} max={80}>
        <ul className="min-h-0 overflow-auto">
          {shown.length === 0 && (
            <li className="p-4 text-xs text-muted">
              {messages.length === 0
                ? "Waiting for messages… publish to a matching subject to see them arrive live."
                : "No messages for this subscription yet."}
            </li>
          )}
          {shown.map((m) => (
            // Not keyed by position: that shifts with every arrival and would redraw every row.
            <li key={`${m.cid}-${m.view.seq}`}>
              <button
                type="button"
                onClick={() => setSelected(m.view)}
                className={cx(
                  "block w-full border-b border-border/60 px-4 py-2 text-left transition-colors hover:bg-surface-2",
                  selected === m.view && "bg-surface-2",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-medium text-content">{m.view.subject}</span>
                  <span className="flex shrink-0 items-center gap-2 text-2xs text-faint">
                    <span className="tabular-nums">{fmtBytes(m.view.size)}</span>
                    <span>{m.view.format}</span>
                  </span>
                </div>
                <div className="truncate font-mono text-xs text-muted">{m.view.preview.slice(0, 100)}</div>
              </button>
            </li>
          ))}
        </ul>

        <div className="min-h-0 overflow-auto p-4">
          {selected ? (
            <div className="space-y-2">
              <MessageMeta view={selected} />
              <PayloadView view={selected} />
              {selected.reply && (
                <ReplyPanel key={`${selected.reply}-${selected.seq}-${selected.ts}`} connId={connId} replyTo={selected.reply} />
              )}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center">
              <p className="text-sm text-muted">Select a message to inspect its payload and headers.</p>
            </div>
          )}
        </div>
      </SplitPane>
    </div>
  );
}

/**
 * Manually respond to a request-reply message. Covers the NATS reply
 * conventions that don't have a home elsewhere in the app: a plain reply,
 * a Services-framework-style error reply (`Nats-Service-Error` headers, the
 * same convention `$SRV` responders use — see the Services page), and
 * multiple replies to the same inbox (the streaming/multi-response pattern).
 */
function ReplyPanel({ connId, replyTo }: { connId: string; replyTo: string }): JSX.Element {
  const [payload, setPayload] = useState("");
  const [headersRaw, setHeadersRaw] = useState("");
  const [asError, setAsError] = useState(false);
  const [errorCode, setErrorCode] = useState("500");
  const [errorMsg, setErrorMsg] = useState("");
  const [sent, setSent] = useState(0);
  const { writeBlocked } = useAccess(connId);

  const send = useMutation({
    mutationFn: () => {
      const headers = parseHeaders(headersRaw);
      if (asError) {
        headers.push({ name: "Nats-Service-Error", value: errorMsg.trim() || "error" });
        headers.push({ name: "Nats-Service-Error-Code", value: errorCode.trim() || "500" });
      }
      return ipc.pubsub.publish({
        connectionId: connId,
        subject: replyTo,
        payload,
        encoding: PayloadEncoding.Utf8,
        headers,
        confirmMs: PUBLISH_CONFIRM_MS,
      });
    },
    onSuccess: () => setSent((n) => n + 1),
  });

  return (
    <Panel className="space-y-2.5 p-3">
      <div className="flex items-center justify-between">
        <SectionLabel>Reply</SectionLabel>
        {sent > 0 && <Badge tone="positive">{sent} sent</Badge>}
      </div>
      <div className="truncate font-mono text-xs text-muted">→ {replyTo}</div>
      <textarea
        className="field-mono min-h-[70px]"
        value={payload}
        onChange={(e) => setPayload(e.target.value)}
        placeholder={asError ? "Optional error detail payload" : "Reply payload"}
        spellCheck={false}
      />
      <label className="flex items-center gap-1.5 text-xs text-muted">
        <input type="checkbox" checked={asError} onChange={(e) => setAsError(e.target.checked)} />
        Reply as a service error (adds Nats-Service-Error headers)
      </label>
      {asError && (
        <div className="grid grid-cols-2 gap-2">
          <input
            className="field"
            value={errorCode}
            onChange={(e) => setErrorCode(e.target.value)}
            placeholder="Error code (e.g. 500)"
          />
          <input
            className="field"
            value={errorMsg}
            onChange={(e) => setErrorMsg(e.target.value)}
            placeholder="Error message"
          />
        </div>
      )}
      <textarea
        className="field-mono min-h-[44px]"
        value={headersRaw}
        onChange={(e) => setHeadersRaw(e.target.value)}
        placeholder="X-Trace-Id: abc123"
        spellCheck={false}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" icon="swap" onClick={() => send.mutate()} disabled={send.isPending || !!writeBlocked} title={writeBlocked}>
          {send.isPending ? "Sending…" : "Send reply"}
        </Button>
        <span className="text-2xs text-faint">
          You can send more than once, for requests that expect several replies.
        </span>
      </div>
      {send.isError && <ErrorNote error={send.error} />}
    </Panel>
  );
}

function FilterChip({
  active,
  count,
  onClick,
  onClose,
  children,
}: {
  active: boolean;
  count: number;
  onClick: () => void;
  onClose?: () => void;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
        active
          ? "border-accent bg-accent text-accent-content"
          : "border-border bg-surface-2 text-muted hover:text-content",
      )}
    >
      <button type="button" onClick={onClick} className="flex items-center gap-1.5">
        <span className="truncate max-w-[15em]">{children}</span>
        <span className={cx("rounded-full px-1 tabular-nums", active ? "bg-black/15" : "bg-border/60")}>{count}</span>
      </button>
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Unsubscribe" className="opacity-70 hover:opacity-100">
          <Icon name="x" size={12} />
        </button>
      )}
    </span>
  );
}
