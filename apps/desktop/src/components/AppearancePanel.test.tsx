import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppearancePanel } from "./AppearancePanel";
import { ThemeProvider } from "../lib/theme";

const tauri = vi.hoisted(() => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/core", async (actual) => ({
  ...(await actual<typeof import("@tauri-apps/api/core")>()),
  invoke: tauri.invoke,
  isTauri: () => true,
}));

const root = document.documentElement;

describe("AppearancePanel", () => {
  beforeEach(() => {
    localStorage.clear();
    root.removeAttribute("style");
    root.classList.remove("dark");
  });

  const open = (onClose = vi.fn()) => {
    render(
      <ThemeProvider>
        <AppearancePanel onClose={onClose} />
      </ThemeProvider>,
    );
    return onClose;
  };

  it("changes mode, theme, accent and motion at once, and resets", async () => {
    const user = userEvent.setup();
    open();

    await user.click(screen.getByRole("radio", { name: "Dark" }));
    expect(root).toHaveClass("dark");
    await user.click(screen.getByRole("radio", { name: "Ocean" }));
    expect(root.style.getPropertyValue("--c-canvas")).toBe("7 26 34");
    await user.click(screen.getByRole("radio", { name: "Rose" }));
    expect(root.style.getPropertyValue("--c-accent")).not.toBe("43 196 224");
    await user.click(screen.getByRole("checkbox", { name: /Reduce motion/ }));
    expect(root.dataset.motion).toBe("reduced");

    await user.click(screen.getByRole("button", { name: "Reset to defaults" }));
    expect(root.style.getPropertyValue("--c-canvas")).toBe("");
    expect(screen.getByRole("radio", { name: "Studio" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "System" })).toBeChecked();
  });

  it("asks the backend for the chosen interface size", async () => {
    open();
    await userEvent.click(screen.getByRole("radio", { name: "Larger" }));
    // The argument is named `req`, as every command in this app takes it.
    expect(tauri.invoke).toHaveBeenCalledWith("ui_set_scale", { req: 125 });
  });

  it("closes with Escape", async () => {
    const onClose = open();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
