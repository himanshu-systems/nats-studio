import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { StreamDiscard, StreamRetention, StreamStorage } from "@bindings";

const js = vi.hoisted(() => ({ listStreams: vi.fn(), streamSubjects: vi.fn(), listConsumers: vi.fn() }));
const pubsub = vi.hoisted(() => ({ subscribe: vi.fn(), unsubscribe: vi.fn() }));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...js }, pubsub: { ...real.ipc.pubsub, ...pubsub } },
  };
});
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { LiveTailView } from "./LiveTailView";

function renderView(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <LiveTailView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  js.listStreams.mockResolvedValue({
    streams: [
      {
        config: { name: "ORDERS", subjects: ["orders.>"], retention: StreamRetention.Limits, storage: StreamStorage.File, discard: StreamDiscard.Old, numReplicas: 1 },
        state: { messages: 45, bytes: 0, firstSeq: 1, lastSeq: 45, consumerCount: 1, numSubjects: 3, numDeleted: 0 },
        createdRfc3339: "2026-12-01T00:00:00Z",
      },
    ],
  });
  js.streamSubjects.mockResolvedValue({
    subjects: [
      { subject: "orders.eu.created", messages: 30 },
      { subject: "orders.eu.paid", messages: 10 },
      { subject: "orders.us.created", messages: 5 },
    ],
    truncated: false,
  });
  js.listConsumers.mockResolvedValue({
    consumers: [
      {
        name: "tap", streamName: "ORDERS", durableName: "tap", isPull: false, deliverSubject: "deliver.tap",
        deliverPolicy: "all", ackPolicy: "explicit", numPending: 0, numAckPending: 0, numRedelivered: 0,
        numWaiting: 0, ackFloorStreamSeq: 0, deliveredStreamSeq: 0,
      },
    ],
  });
  pubsub.subscribe.mockResolvedValue({ subscriptionId: "sub-1" });
});

describe("Live Tail subject suggestions", () => {
  it("suggests stored subjects, branches and deliver subjects from the server", async () => {
    const user = userEvent.setup();
    renderView();
    const input = screen.getByRole("combobox", { name: "Subject to subscribe to" });
    await user.clear(input);
    await user.type(input, "orders.");
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(within(list).getByText("orders.eu.>")).toBeInTheDocument());
    expect(within(list).getByText("40 msgs")).toBeInTheDocument();
    expect(within(list).getByText("orders.eu.created")).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, "tap");
    await waitFor(() => expect(within(screen.getByRole("listbox")).getByText("deliver.tap")).toBeInTheDocument());
  });

  it("picks with the keyboard, subscribes, and remembers the subject", async () => {
    const user = userEvent.setup();
    renderView();
    const input = screen.getByRole("combobox", { name: "Subject to subscribe to" });
    await user.clear(input);
    await user.type(input, "orders.u");
    await waitFor(() => expect(screen.getByRole("option", { name: /orders\.us\.>/ })).toBeInTheDocument());
    await user.keyboard("{ArrowDown}{Enter}");
    expect(input).toHaveValue("orders.us.>");

    await user.keyboard("{Escape}{Enter}");
    await waitFor(() => expect(pubsub.subscribe).toHaveBeenCalledOnce());
    expect(pubsub.subscribe.mock.calls[0]![0]).toMatchObject({ subject: "orders.us.>" });
    expect(JSON.parse(localStorage.getItem("ns.recentSubjects")!)).toEqual(["orders.us.>"]);
  });
});
