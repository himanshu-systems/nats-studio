import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { releaseDate, releaseNotes, spans, type Span } from "../lib/releaseNotes";
import { useEscape } from "../lib/useEscape";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { Button, cx } from "./ui";

type Phase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date" }
  | { kind: "available"; update: Update }
  | { kind: "downloading"; update: Update; downloaded: number; total: number }
  | { kind: "installing" }
  | { kind: "error"; message: string }
  | { kind: "install-failed"; update: Update; message: string };

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** What to do about an install that failed, going by what the system said. */
function installAdvice(message: string): string {
  // A Mac app opened straight from the disk image, or from a download macOS has locked.
  if (/read-only|os error 30|same mount point/i.test(message)) {
    return "NATS Studio can't replace itself where it is running from. Move it to your Applications folder, open it from there and try again.";
  }
  if (/permission|authentication|package/i.test(message)) {
    return "The system didn't allow the install. Try again and enter your password when asked, or install the download from nats.studio.";
  }
  return "Try again, or download the new version from nats.studio and install it over this one.";
}

/**
 * About + auto-update dialog. Drives the Tauri updater flow:
 * idle → checking → (up-to-date | available) → downloading → installing → relaunch,
 * with an error state of its own for a failed check and a failed install.
 */
export function UpdatesDialog({
  open,
  onClose,
  version,
}: {
  open: boolean;
  onClose: () => void;
  version: string;
}): JSX.Element | null {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });

  // Fresh state each time the dialog opens.
  useEffect(() => {
    if (open) setPhase({ kind: "idle" });
  }, [open]);

  // Escape to close (except while installing, when closing would be surprising).
  useEscape(open && phase.kind !== "installing", onClose);

  const runCheck = useCallback(async () => {
    setPhase({ kind: "checking" });
    try {
      const update = await check();
      setPhase(update ? { kind: "available", update } : { kind: "up-to-date" });
    } catch (e) {
      setPhase({ kind: "error", message: errMessage(e) });
    }
  }, []);

  const runInstall = useCallback(async (update: Update) => {
    let downloaded = 0;
    let total = 0;
    setPhase({ kind: "downloading", update, downloaded, total });
    try {
      await update.downloadAndInstall((event) => {
        switch (event.event) {
          case "Started":
            total = event.data.contentLength ?? 0;
            setPhase({ kind: "downloading", update, downloaded, total });
            break;
          case "Progress":
            downloaded += event.data.chunkLength;
            setPhase({ kind: "downloading", update, downloaded, total });
            break;
          case "Finished":
            setPhase({ kind: "installing" });
            break;
        }
      });
      await relaunch();
    } catch (e) {
      setPhase({ kind: "install-failed", update, message: errMessage(e) });
    }
  }, []);

  if (!open) return null;
  const busy = phase.kind === "checking" || phase.kind === "downloading" || phase.kind === "installing";

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="About NATS Studio"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-border bg-surface shadow-panel"
      >
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <Logo size={30} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="text-sm font-semibold tracking-tight text-content">
              NATS <span className="text-brand-gradient">Studio</span>
            </div>
            <div className="text-2xs text-faint">Version {version}</div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
            className="text-muted transition-colors hover:text-content disabled:opacity-40"
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        <div className="space-y-4 px-5 py-5">
          <p className="text-sm leading-relaxed text-muted">
            A desktop workbench for NATS — connect, publish, subscribe, and inspect streams and
            services across your clusters.
          </p>

          <PhaseView phase={phase} onCheck={runCheck} onInstall={runInstall} />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PhaseView({
  phase,
  onCheck,
  onInstall,
}: {
  phase: Phase;
  onCheck: () => void;
  onInstall: (update: Update) => void;
}): JSX.Element {
  switch (phase.kind) {
    case "idle":
      return (
        <Button variant="primary" icon="replay" onClick={onCheck}>
          Check for updates
        </Button>
      );

    case "checking":
      return (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Icon name="replay" size={16} className="animate-spin" />
          Checking for updates…
        </div>
      );

    case "up-to-date":
      return (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-positive">
            <Icon name="check" size={16} />
            No newer version has been published.
          </div>
          <Button variant="outline" size="sm" onClick={onCheck}>
            Check again
          </Button>
        </div>
      );

    case "available":
      return (
        <UpdateCard update={phase.update} onInstall={() => onInstall(phase.update)} />
      );

    case "downloading": {
      const pct = phase.total > 0 ? Math.round((phase.downloaded / phase.total) * 100) : null;
      return (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-sm text-muted">
            <span>Downloading update…</span>
            {pct !== null && <span className="tabular-nums text-content">{pct}%</span>}
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-2">
            <div
              className={cx("h-full rounded-full bg-accent transition-[width]", pct === null && "animate-pulse")}
              style={{ width: pct !== null ? `${pct}%` : "100%" }}
            />
          </div>
        </div>
      );
    }

    case "installing":
      return (
        <div className="flex items-center gap-2 text-sm text-muted">
          <Icon name="replay" size={16} className="animate-spin" />
          Installing — the app will restart…
        </div>
      );

    case "error":
      return <Failure title="Couldn't check for updates." message={phase.message} onRetry={onCheck} />;

    case "install-failed":
      return (
        <Failure
          title="Couldn't install the update."
          advice={installAdvice(phase.message)}
          message={phase.message}
          onRetry={() => onInstall(phase.update)}
        />
      );
  }
}

function Failure(props: { title: string; advice?: string; message: string; onRetry: () => void }): JSX.Element {
  return (
    <div className="space-y-3">
      <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
        <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
        <div className="min-w-0">
          <div className="font-medium">{props.title}</div>
          {props.advice && <p className="mt-1 text-content">{props.advice}</p>}
          <div className="mt-1 break-words text-xs text-danger/80">{props.message}</div>
        </div>
      </div>
      <Button variant="outline" size="sm" icon="replay" onClick={props.onRetry}>
        Try again
      </Button>
    </div>
  );
}

function UpdateCard({ update, onInstall }: { update: Update; onInstall: () => void }): JSX.Element {
  return (
    <div className="space-y-3 rounded-lg border border-accent/25 bg-accent/10 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-content">
          Update available — v{update.version}
        </div>
        <span className="shrink-0 text-2xs text-faint">{releaseDate(update.date)}</span>
      </div>
      {update.body && <Notes body={update.body} />}
      <div className="flex items-center justify-between gap-3">
        <Button variant="primary" size="sm" onClick={onInstall}>
          Download &amp; install
        </Button>
        <span className="text-xs text-muted">The app restarts by itself.</span>
      </div>
    </div>
  );
}

/** What changed, laid out; web addresses are shown to be read, not clicked. */
function Notes({ body }: { body: string }): JSX.Element | null {
  const blocks = releaseNotes(body);
  if (blocks.length === 0) return null;
  return (
    <div
      aria-label="What's new"
      className="max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-border bg-surface p-3 text-xs leading-relaxed text-muted"
    >
      {blocks.map((block) => (
        <p
          key={block.id}
          className={cx(
            "break-words",
            block.kind === "heading" && "font-semibold text-content",
            block.kind === "item" && "relative pl-3 before:absolute before:left-0 before:content-['•']",
          )}
        >
          {spans(block.text).map((span) => (
            <NoteSpan key={span.at} span={span} />
          ))}
        </p>
      ))}
    </div>
  );
}

function NoteSpan({ span }: { span: Span }): JSX.Element {
  switch (span.kind) {
    case "code":
      return <code className="font-mono text-content">{span.text}</code>;
    case "strong":
      return <strong className="font-semibold text-content">{span.text}</strong>;
    case "link":
      return (
        <span>
          {span.text} (<span className="select-all break-all text-accent">{span.url}</span>)
        </span>
      );
    default:
      return <>{span.text}</>;
  }
}
