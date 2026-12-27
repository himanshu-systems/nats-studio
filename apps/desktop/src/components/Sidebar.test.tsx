import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@bindings", async (actual) => ({
  ...(await actual<typeof import("@bindings")>()),
  ipc: { app: { info: () => Promise.resolve({ version: "9.9.9", os: "linux", arch: "x86_64", buildChannel: "dev" }) } },
}));

import { Sidebar } from "./Sidebar";
import { useUiStore } from "../lib/uiStore";
import { useUpdates, type UpdatePhase } from "../lib/updates";

const collapsed = () => useUiStore.getState().sidebarCollapsed;

describe("Sidebar", () => {
  beforeEach(() => {
    localStorage.clear();
    useUiStore.setState({ sidebarCollapsed: false, view: "overview" });
    useUpdates.setState({ phase: { kind: "idle" } });
  });

  const show = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Sidebar />
      </QueryClientProvider>,
    );

  it("collapses to icons and back with Ctrl+B or ⌘B", async () => {
    show();
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(collapsed()).toBe(true);
    await userEvent.keyboard("{Meta>}b{/Meta}");
    expect(collapsed()).toBe(false);
    // Plain "b", as typed into a field, does nothing.
    await userEvent.keyboard("b");
    expect(collapsed()).toBe(false);
  });

  it("says where an update has got to, in place of the version", async () => {
    show();
    expect(await screen.findByText("Version 9.9.9")).toBeInTheDocument();
    const update = { version: "10.0.0" } as never;
    const at = (phase: UpdatePhase) => act(() => useUpdates.setState({ phase }));
    at({ kind: "available", update });
    expect(screen.getByRole("button", { name: "Update available. About and updates" })).toBeInTheDocument();
    at({ kind: "downloading", update, received: 30, total: 40, lastDataAt: 0 });
    expect(screen.getByText("Downloading 75%")).toBeInTheDocument();
    at({ kind: "ready", update });
    expect(screen.getByText("Restart to update")).toBeInTheDocument();
    at({ kind: "download-failed", update, message: "offline" });
    expect(screen.getByText("Update failed")).toBeInTheDocument();
    at({ kind: "idle" });
    expect(screen.getByText("Version 9.9.9")).toBeInTheDocument();
  });

  it("keeps every page, and the way to updates, when collapsed", async () => {
    useUiStore.setState({ sidebarCollapsed: true });
    show();
    expect(screen.getByRole("button", { name: "Streams" })).toHaveAttribute("title", "Streams");
    const about = await screen.findByTitle(/^About and updates\. NATS Studio 9\.9\.9/);
    await userEvent.click(about);
    expect(screen.getByRole("dialog", { name: "About NATS Studio" })).toBeInTheDocument();
  });

  it("collapses when its edge is dragged in, and opens when dragged out", () => {
    show();
    const edge = screen.getByRole("separator", { name: "Resize sidebar" });
    // jsdom lays nothing out: the sidebar's left edge is 0, so x is the width.
    fireEvent.pointerDown(edge, { clientX: 236, pointerId: 1 });
    fireEvent.pointerMove(edge, { clientX: 90, pointerId: 1 });
    expect(collapsed()).toBe(true);
    fireEvent.pointerMove(edge, { clientX: 300, pointerId: 1 });
    expect(collapsed()).toBe(false);
    fireEvent.pointerUp(edge, { pointerId: 1 });
    expect(edge).toHaveAttribute("aria-valuenow", "300");
  });

  it("resizes, collapses and expands from the keyboard", async () => {
    show();
    const edge = screen.getByRole("separator", { name: "Resize sidebar" });
    edge.focus();
    await userEvent.keyboard("{Home}{ArrowLeft}");
    expect(collapsed()).toBe(true);
    await userEvent.keyboard("{ArrowRight}");
    expect(collapsed()).toBe(false);
  });
});
