// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrictMode, type ReactNode } from "react";
import type { SubStreamEvent } from "@bindings";

const api = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn(), request: vi.fn(), publish: vi.fn(), getMessages: vi.fn() }));
vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      pubsub: { ...real.ipc.pubsub, subscribe: api.subscribe, unsubscribe: api.unsubscribe, request: api.request, publish: api.publish },
      jetstream: { ...real.ipc.jetstream, getMessages: api.getMessages },
    },
  };
});
vi.mock("../../lib/access", () => ({ useAccess: () => ({ writeBlocked: undefined }) }));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { DlqView } from "./DlqView";
import { ConfirmProvider } from "../../components/ConfirmDialog";

const handlers: ((e: SubStreamEvent) => void)[] = [];
const answer = (body: object) => ({ payloadBase64: btoa(JSON.stringify(body)), preview: "" });

/** Show the view with one terminated message and press Redeliver on it. */
async function redeliver(): Promise<void> {
  render(<DlqView />, { wrapper: ConfirmProvider });
  await waitFor(() => expect(handlers).toHaveLength(2));
  const advisory = { stream: "JOBS", consumer: "picky", stream_seq: 1, deliveries: 1 };
  act(() =>
    handlers[1]!({
      kind: "message",
      data: { subject: "$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.JOBS.picky", payloadBase64: btoa(JSON.stringify(advisory)), ts: "2026-12-24T00:00:00Z" },
    } as SubStreamEvent),
  );
  fireEvent.click(screen.getByRole("button", { name: "Redeliver" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  handlers.length = 0;
  api.subscribe.mockImplementation(async (_req: unknown, onEvent: (e: SubStreamEvent) => void) => {
    handlers.push(onEvent);
    return { subscriptionId: `s${handlers.length}` };
  });
  api.publish.mockResolvedValue(undefined);
  api.getMessages.mockResolvedValue({
    messages: [
      {
        seq: 1,
        subject: "jobs.billing",
        payloadBase64: btoa("x"),
        headers: [
          { name: "Nats-Msg-Id", value: "invoice-77" },
          { name: "Nats-Expected-Stream", value: "JOBS" },
          { name: "Nats-Rollup", value: "sub" },
          { name: "X-Kind", value: "billing" },
        ],
      },
    ],
  });
});

describe("Dead Letters", () => {
  it("republishes without the headers that would get the copy dropped, and names the new message", async () => {
    api.request.mockResolvedValue(answer({ stream: "JOBS", seq: 2 }));
    await redeliver();
    expect(await screen.findByText("republished as #2")).toBeInTheDocument();
    expect(api.request.mock.calls[0]![0]).toMatchObject({ subject: "jobs.billing", headers: [{ name: "X-Kind", value: "billing" }] });
  });

  it("says when the stream refused the copy", async () => {
    api.request.mockResolvedValue(answer({ error: { description: "maximum messages exceeded", err_code: 10077 }, stream: "JOBS", seq: 0 }));
    await redeliver();
    expect(await screen.findByText("refused: maximum messages exceeded")).toBeInTheDocument();
  });

  it("lists an advisory once when React mounts the page twice", async () => {
    // What the server would do: deliver to every subscription still open on the subject.
    const open = new Map<string, { subject: string; onEvent: (e: SubStreamEvent) => void }>();
    let made = 0;
    api.subscribe.mockImplementation(async (req: { subject: string }, onEvent: (e: SubStreamEvent) => void) => {
      const subscriptionId = `s${++made}`;
      open.set(subscriptionId, { subject: req.subject, onEvent });
      return { subscriptionId };
    });
    api.unsubscribe.mockImplementation(async (id: string) => void open.delete(id));
    render(
      <StrictMode>
        <DlqView />
      </StrictMode>,
      { wrapper: ConfirmProvider },
    );
    await waitFor(() =>
      expect([...open.values()].map((sub) => sub.subject).sort()).toEqual([
        "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.>",
        "$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.>",
      ]),
    );
    const advisory = { stream: "JOBS", consumer: "picky", stream_seq: 1, deliveries: 1 };
    act(() => {
      for (const sub of open.values()) {
        if (!sub.subject.includes("MSG_TERMINATED")) continue;
        sub.onEvent({
          kind: "message",
          data: { subject: "$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.JOBS.picky", payloadBase64: btoa(JSON.stringify(advisory)), ts: "2026-12-24T00:00:00Z" },
        } as SubStreamEvent);
      }
    });
    expect(screen.getAllByRole("button", { name: "Redeliver" })).toHaveLength(1);
  });
});

describe("starting to listen", () => {
  it("does not claim to be listening when nothing could be subscribed", async () => {
    api.subscribe.mockRejectedValue(new Error("permission denied"));
    render(<DlqView />, { wrapper: ConfirmProvider });
    expect(await screen.findByText(/permission denied/)).toBeInTheDocument();
    expect(await screen.findByText(/, not listening/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeInTheDocument();
  });
});
