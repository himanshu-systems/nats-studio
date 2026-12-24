import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const pubsub = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), publish: vi.fn(async () => undefined) }));
const ask = vi.hoisted(() => vi.fn(async (_options: { description: string }) => true));
vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return { ...real, ipc: { ...real.ipc, pubsub: { ...real.ipc.pubsub, ...pubsub } } };
});
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: "READ_WRITE" }] }),
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));
vi.mock("../../components/ConfirmDialog", () => ({ useConfirm: () => ask }));

import { SessionRecorderView } from "./SessionRecorderView";

const message = (seq: number) => ({
  kind: "message",
  data: { seq, subject: "events.a", payloadBase64: "", size: 1, format: "text", compression: "none", preview: `n${seq}`, ts: "", headers: [] },
});

beforeEach(() => {
  vi.clearAllMocks();
  pubsub.subscribe.mockResolvedValue({ subscriptionId: "sub-1" });
});

describe("Session recording limits", () => {
  it("stops by itself when full, keeps what it has, and draws only part of it", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionRecorderView />
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Start recording" }));
    const emit = pubsub.subscribe.mock.calls[0]![1] as (event: unknown) => void;
    act(() => {
      for (let seq = 1; seq <= 20_050; seq += 1) emit(message(seq));
    });

    expect(screen.getByRole("status")).toHaveTextContent("Recording stopped by itself");
    expect(screen.getByText("20000 message(s) — unsaved")).toBeInTheDocument();
    expect(pubsub.unsubscribe).toHaveBeenCalledWith("sub-1");
    expect(screen.getByText("19,500 later.")).toBeInTheDocument();
    expect(screen.getAllByText(/^n\d+$/).length).toBeLessThan(600);
  });
});

describe("Session recording subject", () => {
  it("won't record a pattern nothing could match", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionRecorderView />
      </QueryClientProvider>,
    );
    const input = screen.getByRole("combobox", { name: "Subject to record" });
    await user.clear(input);
    await user.type(input, "events.>.old{Escape}{Enter}");
    expect(screen.getByText("> can only be the last word.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start recording" })).toBeDisabled();
    expect(pubsub.subscribe).not.toHaveBeenCalled();
  });
});

/** Open a saved session of these subjects, a minute apart. */
async function load(user: ReturnType<typeof userEvent.setup>, messages: unknown): Promise<void> {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionRecorderView />
    </QueryClientProvider>,
  );
  const file = new File([JSON.stringify({ subject: "events.>", messages })], "s.json", { type: "application/json" });
  await user.upload(view.container.querySelector('input[type="file"]') as HTMLInputElement, file);
}

const recorded = ["a", "b", "c"].map((name, i) => ({
  receivedAtMs: i * 60_000,
  message: { seq: i + 1, subject: `events.${name}`, payloadBase64: "", size: 0, format: "empty", compression: "none", preview: "", ts: "", headers: [] },
}));
const sent = (): string[] => pubsub.publish.mock.calls.map((c) => (c as unknown as [{ subject: string }])[0].subject);

describe("Session replay", () => {
  it("carries on after a pause without sending a message again", async () => {
    const user = userEvent.setup();
    await load(user, recorded);
    await user.click(await screen.findByRole("button", { name: "Play" }));
    await user.click(await screen.findByRole("button", { name: "Pause" }));
    await user.click(screen.getByRole("button", { name: "Play" }));
    await screen.findByRole("button", { name: "Pause" });
    expect(sent()).toEqual(["events.a", "events.b"]);
  });

  it("says how many it will send when starting part way", async () => {
    const user = userEvent.setup();
    await load(user, recorded);
    await user.click(await screen.findByRole("button", { name: /events\.b/ }));
    await user.click(screen.getByRole("button", { name: "Play" }));
    expect(ask.mock.calls.at(-1)![0].description).toMatch(/^2 of 3 message\(s\), from number 2,/);
    expect(sent()).toEqual(["events.b"]);
  });

  it("turns away a file that only looks like a session", async () => {
    const user = userEvent.setup();
    await load(user, [1, 2, 3]);
    expect(await screen.findByText(/Not a session file/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start recording" })).toBeInTheDocument();
  });
});
