import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const pubsub = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }));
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
vi.mock("../../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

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
