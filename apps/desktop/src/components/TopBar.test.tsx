import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const chrome = vi.hoisted(() => ({
  state: { frameless: false, maximized: false },
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
}));

vi.mock("../lib/windowChrome", () => ({
  useWindowChrome: () => chrome.state,
  windowActions: { minimize: chrome.minimize, toggleMaximize: chrome.toggleMaximize, close: chrome.close },
}));
vi.mock("../lib/theme", () => ({
  useTheme: () => ({ resolved: "dark", toggle: vi.fn() }),
}));
vi.mock("../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [], active: null, setActiveId: vi.fn() }),
}));

import { TopBar } from "./TopBar";
import { useUiStore } from "../lib/uiStore";
import { NAV } from "../nav";
import { PAGE_GUIDES } from "../lib/pageGuides";

function renderTopBar(): HTMLElement {
  render(<TopBar />);
  return screen.getByRole("banner");
}

describe("TopBar window chrome", () => {
  beforeEach(() => {
    chrome.state = { frameless: false, maximized: false };
    vi.clearAllMocks();
  });

  it("draws no window controls and no drag region when the OS title bar is present", () => {
    const header = renderTopBar();
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    expect(header).not.toHaveAttribute("data-tauri-drag-region");
  });

  it("becomes the title bar when the window is frameless (Linux)", async () => {
    chrome.state = { frameless: true, maximized: false };
    const user = userEvent.setup();
    const header = renderTopBar();

    expect(header).toHaveAttribute("data-tauri-drag-region");
    expect(screen.getByRole("heading")).toHaveAttribute("data-tauri-drag-region");
    // Interactive controls must not start a window drag.
    expect(screen.getByRole("button", { name: "Toggle sidebar" })).not.toHaveAttribute("data-tauri-drag-region");

    await user.click(screen.getByRole("button", { name: "Minimize" }));
    await user.click(screen.getByRole("button", { name: "Maximize" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(chrome.minimize).toHaveBeenCalledOnce();
    expect(chrome.toggleMaximize).toHaveBeenCalledOnce();
    expect(chrome.close).toHaveBeenCalledOnce();
  });

  it("offers Restore while maximized", () => {
    chrome.state = { frameless: true, maximized: true };
    renderTopBar();
    expect(screen.getByRole("button", { name: "Restore" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Maximize" })).not.toBeInTheDocument();
  });
});

describe("TopBar page guide", () => {
  beforeEach(() => {
    chrome.state = { frameless: false, maximized: false };
    useUiStore.getState().setView("consumerlab");
  });

  it("explains the page in front, and closes with Escape", async () => {
    renderTopBar();
    await userEvent.click(screen.getByRole("button", { name: /What is this/ }));
    const panel = screen.getByRole("dialog", { name: "About Consumer Lab" });
    expect(panel).toHaveTextContent("fetch messages from a stream");
    expect(panel).toHaveTextContent("nak");
    expect(screen.getByRole("button", { name: "Close guide" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    // It slides out, then goes.
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens and closes a panel with the same button", async () => {
    renderTopBar();
    const button = screen.getByRole("button", { name: /What is this/ });
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("has a guide for every page in the sidebar", () => {
    const pages = NAV.flatMap((s) => s.items.map((i) => i.id));
    expect(pages.filter((id) => !PAGE_GUIDES[id])).toEqual([]);
    for (const id of pages) expect(PAGE_GUIDES[id]!.steps.length).toBeGreaterThan(0);
  });
});
