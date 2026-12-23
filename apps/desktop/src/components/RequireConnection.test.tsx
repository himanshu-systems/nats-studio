import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const conn = vi.hoisted(() => ({ status: "connected" }));
vi.mock("../lib/activeConnection", () => ({
  useActiveConnection: () => {
    const active = { connectionId: "c1", authority: "READ_WRITE", status: conn.status };
    return { active, activeId: "c1", isConnected: conn.status === "connected" };
  },
}));

import { RequireConnection } from "./RequireConnection";

const view = () => <RequireConnection>{() => <input aria-label="draft" />}</RequireConnection>;

describe("RequireConnection", () => {
  it("keeps a shown page, and what was typed in it, through a reconnect", () => {
    conn.status = "connected";
    const { rerender } = render(view());
    const draft = screen.getByRole("textbox", { name: "draft" }) as HTMLInputElement;
    draft.value = "half written";

    conn.status = "reconnecting";
    rerender(view());
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting");
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveValue("half written");

    conn.status = "connected";
    rerender(view());
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "draft" })).toBe(draft);
  });

  it("shows nothing for a connection that never came up", () => {
    conn.status = "connecting";
    render(view());
    expect(screen.getByText("No active connection")).toBeInTheDocument();
  });
});
