import { useEffect, useState, type ReactNode, type JSX } from "react";
import { createPortal } from "react-dom";
import type { Update } from "@tauri-apps/plugin-updater";
import { fmtBytes } from "../features/jetstream/jsFormat";
import { releaseDate, releaseNotes, spans, type Span } from "../lib/releaseNotes";
import {
  checksOnStart,
  downloadPercent,
  setChecksOnStart,
  STALL_MS,
  useUpdates,
  type UpdatePhase,
} from "../lib/updates";
import { useEscape } from "../lib/useEscape";
import { Icon } from "./Icon";
import { Logo } from "./Logo";
import { Button, cx, Toggle } from "./ui";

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

/** What to do about a check or a download that failed. */
function fetchAdvice(message: string): string {
  if (/signature/i.test(message)) {
    return "The file didn't match its signature, so it was not installed. Try again, or download the new version from nats.studio.";
  }
  return "Check your internet connection, then try again.";
}

/**
 * About and updates: check, download, then restart when you choose to. The
 * update itself lives in `lib/updates`, so it carries on with this closed.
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
  const phase = useUpdates((s) => s.phase);
  const dropStaleResult = useUpdates((s) => s.dropStaleResult);
  const [onStart, setOnStart] = useState(checksOnStart);

  useEffect(() => {
    if (open) dropStaleResult();
  }, [open, dropStaleResult]);

  // Only the install itself can't be left: the app is about to restart.
  const busy = phase.kind === "installing";
  useEscape(open && !busy, onClose);

  if (!open) return null;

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
        className="flex max-h-full w-full max-w-md flex-col rounded-xl border border-border bg-surface shadow-pop"
      >
        <div className="flex items-center gap-3 border-b border-border px-5 py-4">
          <Logo size={30} />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="text-sm font-semibold text-content">NATS Studio</div>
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

        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-5">
          <p className="text-sm leading-relaxed text-muted">
            A desktop workbench for NATS: connect, publish, subscribe, and inspect streams and
            services across your clusters.
          </p>

          <PhaseView phase={phase} />
        </div>

        <div className="border-t border-border px-5 py-3">
          <Toggle
            id="check-on-start"
            label="Check for updates at start"
            hint="Asks GitHub whether there is a newer version. Nothing downloads until you say so."
            checked={onStart}
            onChange={(on) => {
              setChecksOnStart(on);
              setOnStart(on);
            }}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PhaseView({ phase }: { phase: UpdatePhase }): JSX.Element {
  const { checkNow, download, install } = useUpdates.getState();

  switch (phase.kind) {
    case "idle":
      return (
        <Button variant="primary" icon="replay" onClick={() => void checkNow()}>
          Check for updates
        </Button>
      );

    case "checking":
      return <Working>Checking for updates…</Working>;

    case "up-to-date":
      return (
        <div className="flex items-center justify-between gap-3">
          <div role="status" className="flex items-center gap-2 text-sm text-positive">
            <Icon name="check" size={16} />
            No newer version has been published.
          </div>
          <Button variant="outline" size="sm" onClick={() => void checkNow()}>
            Check again
          </Button>
        </div>
      );

    case "available":
      return <UpdateCard update={phase.update} onDownload={() => void download()} />;

    case "downloading":
      return <Downloading phase={phase} onStartAgain={() => void download()} />;

    case "verifying":
      return <Working>Download complete. Checking it…</Working>;

    case "ready":
      return (
        <div className="space-y-3">
          <div role="status" className="flex items-center gap-2 text-sm font-medium text-content">
            <Icon name="check" size={16} className="text-positive" />
            Version {phase.update.version} is downloaded
          </div>
          <Button variant="primary" size="sm" onClick={() => void install()}>
            Restart and update
          </Button>
          <p className="text-xs text-muted">
            NATS Studio closes and opens again on the new version. If you quit without doing this,
            it has to be downloaded again.
          </p>
        </div>
      );

    case "installing":
      return (
        <Working>
          Installing version {phase.update.version}. NATS Studio closes and opens again. If your
          computer asks for your password, enter it.
        </Working>
      );

    case "check-failed":
      return (
        <Failure
          title="Couldn't check for updates."
          advice={fetchAdvice(phase.message)}
          message={phase.message}
          onRetry={() => void checkNow()}
        />
      );

    case "download-failed":
      return (
        <Failure
          title="Couldn't download the update."
          advice={fetchAdvice(phase.message)}
          message={phase.message}
          onRetry={() => void download()}
        />
      );

    case "install-failed":
      return (
        <Failure
          title="Couldn't install the update."
          advice={installAdvice(phase.message)}
          message={phase.message}
          onRetry={() => void install()}
        />
      );

    case "restart-failed":
      return (
        <Failure
          title={`Version ${phase.update.version} is installed, but the restart didn't work.`}
          advice="Close NATS Studio and open it again to use the new version."
          message={phase.message}
          retry="Restart now"
          onRetry={() => void install()}
        />
      );
  }
}

function Working({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div role="status" className="flex items-start gap-2 text-sm text-muted">
      <Icon name="replay" size={16} className="mt-0.5 shrink-0 animate-spin" />
      <span>{children}</span>
    </div>
  );
}

/** The time, moving on once a second. */
function useClock(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function Downloading({
  phase,
  onStartAgain,
}: {
  phase: Extract<UpdatePhase, { kind: "downloading" }>;
  onStartAgain: () => void;
}): JSX.Element {
  const now = useClock();
  const percent = downloadPercent(phase);
  const stalled = now - phase.lastDataAt >= STALL_MS;
  const { version } = phase.update;

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span role="status" className="text-content">
          {phase.received === 0 ? `Connecting to download version ${version}…` : `Downloading version ${version}`}
        </span>
        {percent !== null && <span className="tabular-nums text-content">{percent}%</span>}
      </div>
      <div
        role="progressbar"
        aria-label="Download progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="h-2 w-full overflow-hidden rounded-full bg-surface-2"
      >
        {/* With no size to measure against, a short bar travels: it claims no amount. */}
        <div
          className={cx("h-full rounded-full bg-accent", percent === null ? "w-1/4 animate-travel" : "transition-[width]")}
          style={percent === null ? undefined : { width: `${percent}%` }}
        />
      </div>
      {phase.received > 0 && (
        <div className="text-xs tabular-nums text-muted">
          {phase.total ? `${fmtBytes(phase.received)} of ${fmtBytes(phase.total)}` : `${fmtBytes(phase.received)} so far`}
        </div>
      )}
      {stalled ? (
        <div role="alert" className="space-y-2 text-xs text-warning">
          <p>Nothing has arrived for a while. Check your connection.</p>
          <Button variant="outline" size="sm" icon="replay" onClick={onStartAgain}>
            Start again
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted">You can close this window. The download carries on.</p>
      )}
    </div>
  );
}

function Failure(props: {
  title: string;
  advice: string;
  message: string;
  retry?: string;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div className="space-y-3">
      <div role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
        <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
        <div className="min-w-0">
          <div className="font-medium">{props.title}</div>
          <p className="mt-1 text-content">{props.advice}</p>
          <div className="mt-1 break-words text-xs text-danger/80">{props.message}</div>
        </div>
      </div>
      <Button variant="outline" size="sm" icon="replay" onClick={props.onRetry}>
        {props.retry ?? "Try again"}
      </Button>
    </div>
  );
}

function UpdateCard({ update, onDownload }: { update: Update; onDownload: () => void }): JSX.Element {
  return (
    <div className="space-y-3 rounded-lg border border-accent/25 bg-accent/10 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-content">
          Version {update.version} is available
        </div>
        <span className="shrink-0 text-2xs text-faint">{releaseDate(update.date)}</span>
      </div>
      {update.body && <Notes body={update.body} />}
      <div className="flex items-center justify-between gap-3">
        <Button variant="primary" size="sm" onClick={onDownload}>
          Download update
        </Button>
        <span className="text-xs text-muted">You choose when to restart.</span>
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
