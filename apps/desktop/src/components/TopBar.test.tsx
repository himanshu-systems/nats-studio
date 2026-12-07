import { render, screen } from "@testing-library/react";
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
