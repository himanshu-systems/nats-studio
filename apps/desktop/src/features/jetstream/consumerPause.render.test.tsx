import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ConsumerInfoDto } from "@bindings";

const api = vi.hoisted(() => ({
  listStreams: vi.fn(),
  listConsumers: vi.fn(),
  pauseConsumer: vi.fn(),
  resumeConsumer: vi.fn(),
  accountInfo: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return { ...real, ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...api } } };
});
/** The server and access level, changed per test. */
const conn = vi.hoisted(() => ({ version: "2.11.0", authority: "READ_WRITE" }));
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => {
    const active = {
      connectionId: "conn-1",
      authority: conn.authority,
      serverInfo: { version: conn.version, jetstream: true },
    };
    return { active, connections: [active] };
  },
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { useUiStore } from "../../lib/uiStore";
import { ConfirmProvider } from "../../components/ConfirmDialog";
import { ConsumersView } from "./ConsumersView";
import { consumerHealth } from "./jsModel";

function consumer(over: Partial<ConsumerInfoDto> = {}): ConsumerInfoDto {
  return {
    name: "worker",
    streamName: "ORDERS",
    durableName: "worker",
    isPull: true,
    deliverPolicy: "all",
    ackPolicy: "explicit",
    numPending: 4,
    numAckPending: 0,
    numRedelivered: 0,
    numWaiting: 0,
    ackFloorStreamSeq: 0,
    deliveredStreamSeq: 0,
    ...over,
  };
}

function show(info: ConsumerInfoDto): void {
  api.listStreams.mockResolvedValue({ streams: [{ config: { name: "ORDERS", subjects: ["orders.>"] }, state: {} }] });
  api.listConsumers.mockResolvedValue({ consumers: [info] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <ConsumersView />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  conn.version = "2.11.0";
  conn.authority = "READ_WRITE";
  window.innerWidth = 1400;
  useUiStore.setState({ view: "consumers", jsTarget: null });
  api.accountInfo.mockResolvedValue({ apiLevel: 1 });
});

describe("pausing a consumer", () => {
  it("asks first, then pauses for the chosen time", async () => {
    const user = userEvent.setup();
    api.pauseConsumer.mockResolvedValue(consumer({ paused: true }));
    show(consumer());

    await user.click(await screen.findByRole("button", { name: "Pause" }));
    expect(api.pauseConsumer).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Pause consumer" }));

    await waitFor(() =>
      expect(api.pauseConsumer).toHaveBeenCalledWith({
        connectionId: "conn-1",
        streamName: "ORDERS",
        name: "worker",
        seconds: 900,
      }),
    );
  });

  it("offers to resume a paused one, and says why nothing is moving", async () => {
    const user = userEvent.setup();
    api.resumeConsumer.mockResolvedValue(consumer());
    show(consumer({ paused: true, pauseRemainingSeconds: 3660 }));

    expect(await screen.findByText(/Delivery is paused for another 1h1m\. 4 message\(s\) waiting\./)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Resume delivery" }));
    await waitFor(() =>
      expect(api.resumeConsumer).toHaveBeenCalledWith({ connectionId: "conn-1", streamName: "ORDERS", name: "worker" }),
    );
  });

  it("is off for servers older than 2.11 and for read-only connections", async () => {
    conn.version = "2.10.20";
    show(consumer());
    const button = await screen.findByRole("button", { name: "Pause" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "Pausing a consumer needs NATS server 2.11 or later.");
  });

  it("is off for a read-only connection", async () => {
    conn.authority = "READ";
    show(consumer());
    expect(await screen.findByRole("button", { name: "Pause" })).toBeDisabled();
  });
});

describe("a consumer with several filter subjects", () => {
  it("shows them all instead of 'all'", async () => {
    show(consumer({ filterSubjects: ["orders.eu.>", "orders.us.>"] }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("orders.eu.>, orders.us.>")).toBeInTheDocument();
  });

  it("is healthy-checked as paused before it is called stuck", () => {
    expect(consumerHealth(consumer()).label).toBe("No puller");
    expect(consumerHealth(consumer({ paused: true })).label).toBe("Paused");
  });
});
