import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Drawer } from "./Drawer";

function Page(): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Drawer open={open} onClose={() => setOpen(false)} label="Panel" closeLabel="Close panel" title="Panel">
        <p>Inside</p>
      </Drawer>
    </>
  );
}

describe("Drawer", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete document.documentElement.dataset.motion;
  });

  it("slides out before it goes, and gives focus back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Page />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("button", { name: "Close panel" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toHaveClass("animate-slide-out");
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("goes at once when motion is reduced", async () => {
    document.documentElement.dataset.motion = "reduced";
    render(<Page />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await userEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

function Forms(): JSX.Element {
  const [editing, setEditing] = useState<string | null>("orders");
  const [other, setOther] = useState(false);
  return (
    <>
      <Drawer open={editing !== null} onClose={() => setEditing(null)} label={`Edit ${editing ?? ""}`} closeLabel="Close" title={editing}>
        {editing && <input autoFocus aria-label="Name" defaultValue={editing} />}
        <button type="button" onClick={() => setOther(true)}>
          Open another
        </button>
      </Drawer>
      <Drawer open={other} onClose={() => setOther(false)} label="Another" closeLabel="Close another" title="Another">
        <p>Second</p>
      </Drawer>
    </>
  );
}

describe("Drawer with forms", () => {
  it("leaves a field that asked for focus, and keeps its content while closing", async () => {
    render(<Forms />);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    // The owner has cleared what it was editing, but the panel slides out whole.
    expect(screen.getByRole("dialog", { name: "Edit orders" })).toHaveClass("animate-slide-out");
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("orders");
  });

  it("closes only the panel opened last on Escape", async () => {
    document.documentElement.dataset.motion = "reduced";
    render(<Forms />);
    await userEvent.click(screen.getByRole("button", { name: "Open another" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Another" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Edit orders" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    delete document.documentElement.dataset.motion;
  });
});
