import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

function show(onClose = vi.fn()) {
  render(<UpdatesDialog open onClose={onClose} version="0.6.0" />);
  return onClose;
}

const pressCheck = () => userEvent.click(screen.getByRole("button", { name: /Check for updates/ }));

describe("UpdatesDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("says when there is nothing newer", async () => {
    updater.check.mockResolvedValue(null);
    show();
    await pressCheck();
    expect(await screen.findByText("No newer version has been published.")).toBeInTheDocument();
  });

  it("shows what changed, without the download instructions, then installs and restarts", async () => {
    const downloadAndInstall = vi.fn(() => Promise.resolve());
    updater.check.mockResolvedValue({ version: "0.7.0", date: "2026-12-22T16:05:06.718Z", body: BODY, downloadAndInstall });
    show();
    await pressCheck();

    expect(await screen.findByText("Version 0.7.0 is available")).toBeInTheDocument();
    expect(screen.getByText(/2026/)).not.toHaveTextContent("T16:05");
    const notes = screen.getByLabelText("What's new");
    expect(notes).toHaveTextContent("Themes. Eight of them, each in light and dark.");
    expect(notes).not.toHaveTextContent(/Downloads below|\*\*|###/);

    await userEvent.click(screen.getByRole("button", { name: "Download & install" }));
    expect(downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.relaunch).toHaveBeenCalledTimes(1);
  });

  it("tells a failed install from a failed check, says what to do and retries it", async () => {
    const downloadAndInstall = vi.fn(() => Promise.reject(new Error("Read-only file system (os error 30)")));
    updater.check.mockResolvedValue({ version: "0.7.0", downloadAndInstall });
    show();
    await pressCheck();
    await userEvent.click(await screen.findByRole("button", { name: "Download & install" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't install the update.");
    expect(alert).toHaveTextContent("Move it to your Applications folder");
    expect(alert).toHaveTextContent("os error 30");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(downloadAndInstall).toHaveBeenCalledTimes(2);
    expect(updater.relaunch).not.toHaveBeenCalled();
  });

  it("reports a failed check, and closes with Escape", async () => {
    updater.check.mockRejectedValue("error sending request");
    const onClose = show();
    await pressCheck();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't check for updates.");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});
