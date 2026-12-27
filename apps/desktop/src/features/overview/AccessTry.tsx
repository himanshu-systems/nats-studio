import { useAccess } from "../../lib/access";
import { useRef, useState, type JSX } from "react";
import { ipc, NatsStudioError, PayloadEncoding, type SessionIdentityDto, type SubStreamEvent } from "@bindings";
import { Button, cx } from "../../components/ui";
import { Icon } from "../../components/Icon";
import { SubjectInput } from "../../components/SubjectInput";
import { rememberSubject } from "../../lib/subjectSuggest";
import { explainError } from "../messaging/message";
import { predict, suggestTrySubject, trySubjectError, TRY_HEADER, verdict, type TryOp, type TryResult } from "./accessTryModel";
import { useTimeFormat } from "../../lib/time";

/** How long the server gets to refuse before a try counts as accepted. */
const REFUSAL_WINDOW_MS = 750;
const KEEP = 6;

/**
 * "Try it on the server": subscribe to or publish on a subject for real, and
 * show what the server did next to what the reported permissions predicted.
 * Permissions on screen are what the server *says*; this shows it enforcing them.
 */
export function AccessTry({ connId, me }: { connId: string; me?: SessionIdentityDto }): JSX.Element {
  const [subject, setSubject] = useState(() => suggestTrySubject(me));
  const [busy, setBusy] = useState<TryOp | null>(null);
  const [results, setResults] = useState<TryResult[]>([]);
  const nextId = useRef(1);

  const subj = subject.trim();
  const { readBlocked, writeBlocked } = useAccess(connId);
  const pubError = writeBlocked ?? trySubjectError("publish", subj);
  const subError = readBlocked ?? trySubjectError("subscribe", subj);

  const run = async (op: TryOp): Promise<void> => {
    setBusy(op);
    rememberSubject(subj);
    const predicted = predict(me, op, subj);
    let outcome: Pick<TryResult, "ok" | "reason" | "failed">;
    try {
      outcome = await withinLimit(op === "publish" ? tryPublish(connId, subj) : trySubscribe(connId, subj));
    } catch (e) {
      outcome = fromError(e);
    }
    const result: TryResult = { id: nextId.current++, op, subject: subj, predicted, at: Date.now(), ...outcome };
    setResults((prev) => [result, ...prev].slice(0, KEEP));
    setBusy(null);
  };

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <div>
        <h4 className="text-sm font-medium text-content">Try it on the server</h4>
        <p className="mt-0.5 text-xs text-muted">
          The lists above are what the server reports. To see it enforce them, try a subject: the app really subscribes
          or publishes, and shows what the server answered.
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-[14rem] flex-1">
          <SubjectInput connId={connId} value={subject} onChange={setSubject} placeholder="orders.new" aria-label="Subject to try" />
        </div>
        <Button
          variant="outline"
          icon="signal"
          disabled={busy !== null || subError !== null}
          title={subError ?? "Subscribe for a moment, then unsubscribe. Nothing is sent."}
          onClick={() => void run("subscribe")}
        >
          {busy === "subscribe" ? "Trying…" : "Try subscribing"}
        </Button>
        <Button
          variant="outline"
          icon="send"
          disabled={busy !== null || pubError !== null}
          title={pubError ?? "Publish one empty message"}
          onClick={() => void run("publish")}
        >
          {busy === "publish" ? "Trying…" : "Try publishing"}
        </Button>
      </div>
      {subj !== "" && pubError && !subError ? (
        <p className="text-xs text-muted">Publishing needs one concrete subject; wildcards can only be subscribed to.</p>
      ) : (
        <p className="text-xs text-faint">
          Try publishing sends one real, empty message with the header <code className="font-mono">{TRY_HEADER}: access</code>.
          Subscribers on that subject, and a stream that stores it, receive it.
        </p>
      )}
      {results.length > 0 && (
        <ul aria-label="Access tries" className="divide-y divide-border rounded-lg border border-border">
          {results.map((r) => (
            <TryRow key={r.id} r={r} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TryRow({ r }: { r: TryResult }): JSX.Element {
  const time = useTimeFormat().clock(r.at);
  const surprise = !r.failed && r.predicted !== "unknown" && r.ok !== (r.predicted === "allowed");
  return (
    <li className="flex items-start gap-3 px-3 py-2.5 text-sm">
      <span className="mt-0.5 shrink-0">
        <span className="sr-only">{r.failed ? "inconclusive" : r.ok ? "accepted" : "refused"}: </span>
        {r.failed ? (
          <Icon name="alert" size={16} className="text-warning" />
        ) : r.ok ? (
          <Icon name="check" size={16} className="text-positive" />
        ) : (
          <Icon name="x" size={16} className="text-danger" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-content">
          {r.op === "publish" ? "Publish to" : "Subscribe to"} <code className="font-mono text-code">{r.subject}</code>
          <span className="text-muted">: {r.failed ? "couldn't tell" : r.ok ? "accepted" : "refused by the server"}</span>
        </p>
        <p className={cx("text-xs", surprise ? "text-warning" : "text-muted")}>{verdict(r)}</p>
        {r.reason && <p className="mt-0.5 break-words font-mono text-2xs text-faint">{r.reason}</p>}
      </div>
      <time className="shrink-0 text-2xs tabular-nums text-faint">{time}</time>
    </li>
  );
}

type Outcome = Pick<TryResult, "ok" | "reason" | "failed">;

/** A try that gets no answer at all (the app lost the connection) must not spin forever. */
const TRY_LIMIT_MS = 5000;

function withinLimit(attempt: Promise<Outcome>): Promise<Outcome> {
  return Promise.race([
    attempt,
    new Promise<Outcome>((resolve) =>
      setTimeout(() => resolve({ ok: false, failed: true, reason: `No answer within ${TRY_LIMIT_MS / 1000} s. Check the connection.` }), TRY_LIMIT_MS),
    ),
  ]);
}

function fromError(e: unknown): Outcome {
  const refused = e instanceof NatsStudioError && e.code === "PERMISSION_DENIED";
  return { ok: false, reason: explainError(e).summary, failed: !refused };
}

async function tryPublish(connId: string, subject: string): Promise<Outcome> {
  await ipc.pubsub.publish({
    connectionId: connId,
    subject,
    payload: "",
    encoding: PayloadEncoding.Utf8,
    headers: [{ name: TRY_HEADER, value: "access" }],
    confirmMs: REFUSAL_WINDOW_MS,
  });
  return { ok: true };
}

/** Subscribe, give the server a moment to refuse, then unsubscribe. */
async function trySubscribe(connId: string, subject: string): Promise<Outcome> {
  let refusal: unknown = null;
  const handle = await ipc.pubsub.subscribe({ connectionId: connId, subject }, (event: SubStreamEvent) => {
    if (event.kind === "error") refusal = new NatsStudioError(event.data);
  });
  await new Promise((resolve) => setTimeout(resolve, REFUSAL_WINDOW_MS));
  void ipc.pubsub.unsubscribe(handle.subscriptionId);
  return refusal ? fromError(refusal) : { ok: true };
}
