import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "./AppearancePanel";
import { ThemeProvider } from "../lib/theme";
import { useUiStore } from "../lib/uiStore";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(() => Promise.resolve(null)),
  setTheme: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke: tauri.invoke,
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTheme: tauri.setTheme }) }));

const root = document.documentElement;

describe("AppearancePanel", () => {
  beforeEach(() => {
    localStorage.clear();
    root.removeAttribute("style");
    root.classList.remove("dark");
    useUiStore.setState({ sidebarCollapsed: false });
    vi.clearAllMocks();
  });

  const open = (onClose = vi.fn()) => {
    render(
      <ThemeProvider>
        <AppearancePanel onClose={onClose} />
      </ThemeProvider>,
    );
    return onClose;
  };
  const tab = (name: string) => userEvent.click(screen.getByRole("tab", { name }));
  const pick = async (list: RegExp, option: string) => {
    await userEvent.click(screen.getByRole("button", { name: list }));
    // The option itself, not a list's own button ("Interface font: …").
    const choices = screen.getAllByRole("button", { name: new RegExp(`^${option}`) });
    await userEvent.click(choices.find((b) => !b.getAttribute("aria-label")?.includes("font:"))!);
  };

  it("changes mode, theme and accent at once, and resets", async () => {
    open();

    await userEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(root).toHaveClass("dark");
    // The system's own title bar goes dark with the app.
    await waitFor(() => expect(tauri.setTheme).toHaveBeenLastCalledWith("dark"));
    await userEvent.click(screen.getByRole("radio", { name: "Ocean" }));
    expect(root.style.getPropertyValue("--c-canvas")).toBe("7 26 34");
    await userEvent.click(screen.getByRole("radio", { name: "Rose" }));
    expect(root.style.getPropertyValue("--c-accent")).not.toBe("43 196 224");

    await userEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(root.style.getPropertyValue("--c-canvas")).toBe("");
    expect(screen.getByRole("radio", { name: "Studio" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "System" })).toBeChecked();
    await waitFor(() => expect(tauri.setTheme).toHaveBeenLastCalledWith(null));
  });

  it("changes the text size, fonts and how lines are drawn", async () => {
    open();
    await tab("Text");

    fireEvent.change(screen.getByRole("slider", { name: "Text size" }), { target: { value: "120" } });
    expect(root.style.getPropertyValue("--text-scale")).toBe("1.2");
    expect(screen.getByText("120%")).toBeInTheDocument();
    await pick(/^Interface font:/, "Inter");
    expect(root.style.getPropertyValue("--font-ui")).toBe('"Inter Variable"');
    await pick(/^Code font/, "Source Code Pro");
    expect(root.style.getPropertyValue("--font-code")).toBe('"Source Code Pro Variable"');
    expect(screen.getByRole("button", { name: "Code font: Source Code Pro" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "Font ligatures" }));
    await userEvent.click(screen.getByRole("switch", { name: "Wrap long lines" }));
    expect([root.dataset.ligatures, root.dataset.wrap]).toEqual(["on", "on"]);

    await userEvent.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(root.style.getPropertyValue("--text-scale")).toBe("");
    expect(root.style.getPropertyValue("--font-ui")).toBe("");
  });

  it("zooms in steps and back to actual size", async () => {
    open();
    await tab("Layout");

    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    // The argument is named `req`, as every command in this app takes it.
    expect(tauri.invoke).toHaveBeenLastCalledWith("ui_set_scale", { req: 125 });
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Actual size" }));
    expect(screen.getByRole("status", { name: "Zoom level" })).toHaveTextContent("100%");
  });

  it("zooms from the keyboard, as a browser does", async () => {
    open();

    await userEvent.keyboard("{Control>}={/Control}");
    expect(tauri.invoke).toHaveBeenLastCalledWith("ui_set_scale", { req: 110 });
    await userEvent.keyboard("{Control>}-{/Control}{Control>}-{/Control}");
    expect(tauri.invoke).toHaveBeenLastCalledWith("ui_set_scale", { req: 90 });
    await userEvent.keyboard("{Meta>}0{/Meta}");
    expect(tauri.invoke).toHaveBeenLastCalledWith("ui_set_scale", { req: 100 });
  });

  it("sets the sidebar, times, motion and where to start", async () => {
    open();
    await tab("Layout");

    await userEvent.click(screen.getByRole("switch", { name: "Compact sidebar" }));
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "ISO 8601 (UTC)" }));
    await userEvent.click(screen.getByRole("switch", { name: "Reopen the last page" }));
    expect(JSON.parse(localStorage.getItem("appearance")!)).toMatchObject({ time: "iso", reopenLastPage: true });
    await userEvent.click(screen.getByRole("switch", { name: "Reduce motion" }));
    expect(root.dataset.motion).toBe("reduced");
  });

  it("moves between its sections with the arrow keys", async () => {
    open();
    screen.getByRole("tab", { name: "Theme" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Text" })).toHaveFocus();
    expect(screen.getByRole("slider", { name: "Text size" })).toBeInTheDocument();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "Layout" })).toHaveAttribute("aria-selected", "true");
  });

  it("closes with Escape, Done or its close button", async () => {
    const onClose = open();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await userEvent.click(screen.getByRole("button", { name: "Close appearance" }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("keeps Escape to an open list, not the panel behind it", async () => {
    const onClose = open();
    await tab("Text");
    await userEvent.click(screen.getByRole("button", { name: /^Interface font/ }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: /^Inter$/ })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
