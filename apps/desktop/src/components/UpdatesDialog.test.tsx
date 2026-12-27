import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { updateStatus, useStartupUpdateCheck, useUpdates } from "../lib/updates";
import { UpdatesDialog } from "./UpdatesDialog";

const updater = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn(() => Promise.resolve()) }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: updater.check }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: updater.relaunch }));

const BODY = `Cross-platform desktop GUI for NATS + JetStream.

**Downloads below** — pick your OS:
- Windows: \`.msi\`

## What's new

### Added

- **Themes.** Eight of them,
  each in light and dark.
`;

type Event = { event: "Started"; data: { contentLength?: number } } | { event: "Progress"; data: { chunkLength: number } } | { event: "Finished" };

/** An update whose downloads are driven from the test, one entry per call. */
function fakeUpdate(install: () => Promise<void> = () => Promise.resolve()) {
  const calls: { emit: (e: Event) => void; finish: () => void; fail: (e: Error) => void }[] = [];
  const download = vi.fn(
    (onEvent: (e: Event) => void) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ emit: onEvent, finish: resolve, fail: reject });
      }),
  );
  const update = { version: "0.7.0", date: "2026-12-22T16:05:06.718Z", body: BODY, download, install: vi.fn(install) };
  const emit = (call: number, ...events: Event[]) => act(async () => events.forEach((e) => calls[call]!.emit(e)));
  const finish = (call: number) => act(async () => calls[call]!.finish());
  const fail = (call: number, message: string) => act(async () => calls[call]!.fail(new Error(message)));
  return { update, emit, finish, fail };
}

const started = (contentLength?: number): Event => ({ event: "Started", data: { contentLength } });
const chunk = (chunkLength: number): Event => ({ event: "Progress", data: { chunkLength } });

function show(onClose = vi.fn()) {
  const view = render(<UpdatesDialog open onClose={onClose} version="0.6.0" />);
  const reopen = () => {
    view.rerender(<UpdatesDialog open={false} onClose={onClose} version="0.6.0" />);
    view.rerender(<UpdatesDialog open onClose={onClose} version="0.6.0" />);
  };
  return { onClose, reopen };
}

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const bar = () => screen.getByRole("progressbar", { name: "Download progress" });

/** Check, find `fake`, and start downloading it. */
async function startDownload(fake: ReturnType<typeof fakeUpdate>) {
  updater.check.mockResolvedValue(fake.update);
  const dialog = show();
  await press(/Check for updates/);
  await press("Download update");
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUpdates.setState({ phase: { kind: "idle" } });
});
afterEach(() => vi.useRealTimers());

describe("UpdatesDialog", () => {
  it("says when there is nothing newer, and asks afresh when opened again", async () => {
    updater.check.mockResolvedValue(null);
    const { reopen } = show();
    await press(/Check for updates/);
    expect(screen.getByText("No newer version has been published.")).toBeInTheDocument();
    expect(updater.check).toHaveBeenCalledWith({ timeout: 30_000 });
    reopen();
    expect(screen.getByRole("button", { name: /Check for updates/ })).toBeInTheDocument();
  });

  it("shows what changed without the download instructions", async () => {
    updater.check.mockResolvedValue(fakeUpdate().update);
    show();
    await press(/Check for updates/);
    expect(screen.getByText("Version 0.7.0 is available")).toBeInTheDocument();
    expect(screen.getByText(/2026/)).not.toHaveTextContent("T16:05");
    const notes = screen.getByLabelText("What's new");
    expect(notes).toHaveTextContent("Themes. Eight of them, each in light and dark.");
    expect(notes).not.toHaveTextContent(/Downloads below|\*\*|###/);
  });

  it("downloads with true progress, and restarts only when asked", async () => {
    const fake = fakeUpdate();
    await startDownload(fake);
    // Nothing has arrived yet, so no amount is claimed.
    expect(screen.getByText("Connecting to download version 0.7.0…")).toBeInTheDocument();
    expect(bar()).not.toHaveAttribute("aria-valuenow");

    await fake.emit(0, started(2 * 1024 * 1024), chunk(1024 * 1024));
    expect(screen.getByText("Downloading version 0.7.0")).toBeInTheDocument();
    expect(bar()).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("1.0 MiB of 2.0 MiB")).toBeInTheDocument();

    // 99.9% is not 100%.
    await fake.emit(0, chunk(1024 * 1024 - 2000));
    expect(bar()).toHaveAttribute("aria-valuenow", "99");

    await fake.emit(0, chunk(2000), { event: "Finished" });
    expect(screen.getByRole("status")).toHaveTextContent("Download complete. Checking it…");
    expect(fake.update.install).not.toHaveBeenCalled();

    await fake.finish(0);
    expect(screen.getByRole("status")).toHaveTextContent("Version 0.7.0 is downloaded");
    expect(updater.relaunch).not.toHaveBeenCalled();
    // A late event must not take the screen back to "downloading".
    await fake.emit(0, chunk(10), { event: "Finished" });
    expect(screen.getByRole("status")).toHaveTextContent("Version 0.7.0 is downloaded");

    await press("Restart and update");
    expect(fake.update.install).toHaveBeenCalledTimes(1);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);
  });

  it("shows bytes and no percentage when the size is unknown", async () => {
    const fake = fakeUpdate();
    await startDownload(fake);
    await fake.emit(0, started(), chunk(3 * 1024 * 1024));
    expect(screen.getByText("3.0 MiB so far")).toBeInTheDocument();
    expect(bar()).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("keeps downloading while closed, and shows the same download when opened again", async () => {
    const fake = fakeUpdate();
    const { reopen, onClose } = await startDownload(fake);
    await fake.emit(0, started(1000), chunk(250));
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
    await fake.emit(0, chunk(250));
    reopen();
    expect(bar()).toHaveAttribute("aria-valuenow", "50");
    expect(screen.queryByRole("button", { name: /Check for updates/ })).not.toBeInTheDocument();
    expect(fake.update.download).toHaveBeenCalledTimes(1);
  });

  it("says when the data stops arriving, and can start again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fake = fakeUpdate();
    updater.check.mockResolvedValue(fake.update);
    show();
    await act(() => useUpdates.getState().checkNow());
    act(() => void useUpdates.getState().download());
    await fake.emit(0, started(1000), chunk(100));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(screen.getByRole("alert")).toHaveTextContent("Nothing has arrived for a while.");

    act(() => screen.getByRole("button", { name: "Start again" }).click());
    expect(fake.update.download).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Connecting to download version 0.7.0…")).toBeInTheDocument();
    // The abandoned attempt has no say, whether it wakes up or fails.
    await fake.emit(0, chunk(500));
    await fake.fail(0, "connection reset");
    expect(screen.getByText("Connecting to download version 0.7.0…")).toBeInTheDocument();
    await fake.emit(1, started(1000), chunk(400));
    expect(bar()).toHaveAttribute("aria-valuenow", "40");
  });

  it("says a download failed, and tries it again", async () => {
    const fake = fakeUpdate();
    await startDownload(fake);
    await fake.fail(0, "error sending request for url");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't download the update.");
    expect(alert).toHaveTextContent("Check your internet connection");
    await press("Try again");
    expect(fake.update.download).toHaveBeenCalledTimes(2);
  });

  it("does not install a file that fails its signature", async () => {
    const fake = fakeUpdate();
    await startDownload(fake);
    await fake.fail(0, "The signature verification failed");
    expect(screen.getByRole("alert")).toHaveTextContent("it was not installed");
    expect(fake.update.install).not.toHaveBeenCalled();
  });

  it("tells a failed install apart, says what to do, and retries without downloading again", async () => {
    const fake = fakeUpdate(() => Promise.reject(new Error("Read-only file system (os error 30)")));
    await startDownload(fake);
    await fake.finish(0);
    await press("Restart and update");

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Couldn't install the update.");
    expect(alert).toHaveTextContent("Move it to your Applications folder");
    expect(alert).toHaveTextContent("os error 30");
    await press("Try again");
    expect(fake.update.install).toHaveBeenCalledTimes(2);
    expect(fake.update.download).toHaveBeenCalledTimes(1);
    expect(updater.relaunch).not.toHaveBeenCalled();
  });

  it("says the update is installed when only the restart fails", async () => {
    updater.relaunch.mockRejectedValueOnce(new Error("could not spawn"));
    const fake = fakeUpdate();
    await startDownload(fake);
    await fake.finish(0);
    await press("Restart and update");
    expect(screen.getByRole("alert")).toHaveTextContent("Version 0.7.0 is installed");
    expect(screen.queryByText("Couldn't install the update.")).not.toBeInTheDocument();
    await press("Restart now");
    expect(updater.relaunch).toHaveBeenCalledTimes(2);
    expect(fake.update.install).toHaveBeenCalledTimes(1);
  });

  it("reports a failed check, and closes with Escape", async () => {
    updater.check.mockRejectedValue("error sending request");
    const { onClose } = show();
    await press(/Check for updates/);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't check for updates.");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the check at start-up", () => {
  const start = async () => {
    vi.useFakeTimers();
    renderHook(() => useStartupUpdateCheck());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
  };

  it("reports only a newer version", async () => {
    updater.check.mockResolvedValue(fakeUpdate().update);
    await start();
    expect(updateStatus(useUpdates.getState().phase)).toEqual({ text: "Update available" });
  });

  it("stays quiet when it fails or finds nothing", async () => {
    updater.check.mockRejectedValue(new Error("offline"));
    await start();
    expect(useUpdates.getState().phase.kind).toBe("idle");
    updater.check.mockResolvedValue(null);
    await act(() => useUpdates.getState().checkQuietly());
    expect(useUpdates.getState().phase.kind).toBe("idle");
  });

  it("is not made when turned off in the dialog", async () => {
    show();
    await userEvent.click(screen.getByRole("switch", { name: "Check for updates at start" }));
    await start();
    expect(updater.check).not.toHaveBeenCalled();
  });
});
