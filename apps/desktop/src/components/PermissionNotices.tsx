import { useEffect, useRef, useState, type JSX } from "react";
import { onAppEvent, PermissionOperation, type PermissionViolationDto } from "@bindings";
import { useActiveConnection } from "@/lib/activeConnection";
import { Icon } from "./Icon";

/** How long a notice stays up after its last repeat. */
const NOTICE_MS = 8_000;
const MAX_NOTICES = 3;

export interface Notice {
  key: string;
  text: string;
  count: number;
  at: number;
}

const VERB: Record<PermissionOperation, string> = {
  [PermissionOperation.Publish]: "publish to",
  [PermissionOperation.Subscribe]: "subscription to",
  [PermissionOperation.PublishReply]: "the reply subject",
};

export function noticeText(v: PermissionViolationDto): string {
  const queue = v.queue ? ` in queue group "${v.queue}"` : "";
  return `The server refused ${VERB[v.operation]} "${v.subject}"${queue}.`;
}

/** Add a violation to the list, merging repeats of the same refusal. */
export function addNotice(list: Notice[], v: PermissionViolationDto, now: number): Notice[] {
  const key = `${v.operation}|${v.subject}|${v.queue ?? ""}`;
  const existing = list.find((n) => n.key === key);
  if (existing) {
    return list.map((n) => (n.key === key ? { ...n, count: n.count + 1, at: now } : n));
  }
  return [...list, { key, text: noticeText(v), count: 1, at: now }].slice(-MAX_NOTICES);
}

/**
 * Refusals no running call was waiting for (ADR-0023 §2.3): e.g. one ack in an
 * "Ack all" loop, which publishes without waiting. A refusal that failed a call
 * is already shown by that call's error, so only unattributed ones appear here.
 */
export function PermissionNotices(): JSX.Element | null {
  const { activeId } = useActiveConnection();
  const [notices, setNotices] = useState<Notice[]>([]);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  useEffect(() => {
    const unlisten = onAppEvent((event) => {
      const payload = event.payload;
      if (payload.topic !== "permissionViolation") return;
      const v = payload.data;
      if (v.attributed || v.connectionId !== activeRef.current) return;
      setNotices((list) => addNotice(list, v, Date.now()));
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (notices.length === 0) return;
    const next = Math.min(...notices.map((n) => n.at)) + NOTICE_MS - Date.now();
    const timer = setTimeout(
      () => setNotices((list) => list.filter((n) => Date.now() - n.at < NOTICE_MS)),
      Math.max(next, 0),
    );
    return () => clearTimeout(timer);
  }, [notices]);

  useEffect(() => setNotices([]), [activeId]);

  if (notices.length === 0) return null;
  return (
    <div className="pointer-events-none absolute bottom-3 right-3 z-50 flex w-80 flex-col gap-2" role="status">
      {notices.map((n) => (
        <div
          key={n.key}
          className="pointer-events-auto flex items-start gap-2 rounded-lg border border-warning/30 bg-surface p-2.5 text-xs shadow-lg"
        >
          <Icon name="alert" size={14} className="mt-0.5 shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium text-content">
              {n.text}
              {n.count > 1 && <span className="ml-1 text-muted">×{n.count}</span>}
            </p>
            <p className="mt-0.5 text-muted">Permission denied. The connection is still open.</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setNotices((list) => list.filter((x) => x.key !== n.key))}
            className="shrink-0 rounded-md p-0.5 text-muted transition-colors hover:text-content"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
