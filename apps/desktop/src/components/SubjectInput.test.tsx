import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type JSX } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listStreams: vi.fn(), listConsumers: vi.fn(), streamSubjects: vi.fn() }));
vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return { ...real, ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...api } } };
});

import { loadRecent, remember } from "../lib/recents";
import { RecentInput } from "./RecentInput";
import { SubjectInput } from "./SubjectInput";

function Field({ within }: { within?: string[] }): JSX.Element {
  const [value, setValue] = useState("");
  return <SubjectInput connId="c" value={value} onChange={setValue} within={within} />;
}

function show(ui: JSX.Element): void {
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

const offered = (): (string | null)[] =>
  screen.queryAllByRole("option").map((o) => o.querySelector("span")!.textContent);

beforeEach(() => {
  localStorage.clear();
  api.listStreams.mockResolvedValue({ streams: [] });
  api.listConsumers.mockResolvedValue({ consumers: [] });
  api.streamSubjects.mockResolvedValue({ subjects: [] });
});

describe("recently used in a subject field", () => {
  it("offers them newest first, and picking one fills the field", async () => {
    remember("subject", "a.first");
    remember("subject", "z.second");
    const user = userEvent.setup();
    show(<Field />);
    await user.click(screen.getByRole("combobox", { name: "Subject" }));
    expect(offered()).toEqual(["z.second", "a.first"]);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(screen.getByRole("combobox", { name: "Subject" })).toHaveValue("a.first");
  });

  it("forgets one with its button or Shift+Delete", async () => {
    for (const s of ["keep.me", "typo.one", "typo.two"]) remember("subject", s);
    const user = userEvent.setup();
    show(<Field />);
    await user.click(screen.getByRole("combobox", { name: "Subject" }));
    await user.click(screen.getByRole("button", { name: "Forget typo.one" }));
    expect(offered()).toEqual(["typo.two", "keep.me"]);
    await user.keyboard("{ArrowDown}{Shift>}{Delete}{/Shift}");
    expect(offered()).toEqual(["keep.me"]);
    expect(loadRecent("subject")).toEqual(["keep.me"]);
  });

  it("only offers those that fall within the patterns given", async () => {
    remember("subject", "billing.paid");
    remember("subject", "orders.new");
    const user = userEvent.setup();
    show(<Field within={["orders.>"]} />);
    await user.click(screen.getByRole("combobox", { name: "Subject" }));
    expect(offered()).toEqual(["orders.new"]);
  });
});

describe("other remembered fields", () => {
  function Group(): JSX.Element {
    const [value, setValue] = useState("");
    return <RecentInput kind="queueGroup" aria-label="Queue group" value={value} onChange={setValue} />;
  }

  it("narrows as you type and offers nothing it has not seen", async () => {
    remember("queueGroup", "billing");
    remember("queueGroup", "workers");
    const user = userEvent.setup();
    show(<Group />);
    const field = screen.getByRole("combobox", { name: "Queue group" });
    await user.click(field);
    expect(offered()).toEqual(["workers", "billing"]);
    await user.type(field, "bil");
    expect(offered()).toEqual(["billing"]);
    await user.type(field, "x");
    expect(offered()).toEqual([]);
  });
});

describe("Escape in a subject field", () => {
  it("closes the suggestions without closing what the field sits in", async () => {
    const outer = vi.fn();
    window.addEventListener("keydown", outer);
    remember("subject", "a.first");
    const user = userEvent.setup();
    show(<Field />);
    await user.click(screen.getByRole("combobox", { name: "Subject" }));
    expect(offered()).toEqual(["a.first"]);
    await user.keyboard("{Escape}");
    expect(offered()).toEqual([]);
    expect(outer).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(outer).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", outer);
  });
});
