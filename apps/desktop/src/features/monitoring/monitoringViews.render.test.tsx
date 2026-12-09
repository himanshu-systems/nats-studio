import { render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { type ConnInfoDto, type ConnzDto, type VarzDto } from "@bindings";

const api = vi.hoisted(() => ({
  varz: vi.fn(),
  connz: vi.fn(),
  listStreams: vi.fn(),
  ping: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      monitor: { varz: api.varz, connz: api.connz },
      jetstream: {
        ...real.ipc.jetstream,
        listStreams: api.listStreams,
        accountInfo: async () => ({ apiLevel: 5, memory: 0, storage: 0, streams: 0, consumers: 0, apiTotal: 0, apiErrors: 0 }),
      },
      connection: { ...real.ipc.connection, ping: api.ping },
    },
  };
});
vi.mock("../../lib/monitorUrl", () => ({ useMonitorUrl: () => ({ url: "http://localhost:8222", isCustom: true }) }));
vi.mock("../../lib/activeConnection", () => {
  const active = {
    connectionId: "conn-1",
    profileId: "p1",
    name: "Local dev",
    status: "connected",
    serverInfo: { serverId: "S", serverName: "nats-studio-dev", version: "2.15.3", proto: 1, host: "0.0.0.0", port: 4222, maxPayload: 1, jetstream: true, authRequired: true, tlsRequired: false },
  };
  return { useActiveConnection: () => ({ activeId: "conn-1", active, connections: [active] }) };
});
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { useUiStore } from "../../lib/uiStore";
import { MetricsView } from "./MetricsView";
import { OverviewView } from "../overview/OverviewView";

/** Field values from a real nats-server 2.15.3 /varz. */
function varz(over: Partial<VarzDto> = {}): VarzDto {
  return {
    serverName: "nats-studio-dev",
    version: "2.15.3",
    start: "2026-12-09T15:42:02.573815798Z",
    now: "2026-12-09T16:42:15.000000000Z",
    connections: 5,
    totalConnections: 55,
    maxConnections: 1000,
    routes: 0,
    leafnodes: 0,
    inMsgs: 20009,
    outMsgs: 23431,
    inBytes: 114926,
    outBytes: 1388350,
    inClientMsgs: 20009,
    outClientMsgs: 23431,
    inClientBytes: 114926,
    outClientBytes: 1388350,
    slowConsumers: 0,
    subscriptions: 96,
    uptime: "1h0m13s",
    cpu: 14,
    mem: 22458368,
    cores: 12,
    jetstream: { memory: 0, storage: 300476, maxMemory: 268435456, maxStorage: 2147483648, apiTotal: 885, apiErrors: 12 },
    ...over,
  };
}

function conn(cid: number, over: Partial<ConnInfoDto> = {}): ConnInfoDto {
  return { cid, kind: "Client", ip: "172.18.0.1", port: 40000 + cid, subscriptions: 4, inMsgs: 0, outMsgs: 0, inBytes: 0, outBytes: 0, uptime: "15m", pendingBytes: 0, subscriptionsList: [], ...over };
}

const connz = (n = 2): ConnzDto => ({
  now: "2026-12-09T16:42:15Z",
  numConnections: n,
  total: n,
  connections: Array.from({ length: n }, (_, i) => conn(100 + i)),
});

/** Serve the given /varz snapshots in order, repeating the last one. */
function serveVarz(...snaps: VarzDto[]): void {
  let i = 0;
  api.varz.mockImplementation(async () => snaps[Math.min(i++, snaps.length - 1)]);
}

function renderView(view: JSX.Element): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(<QueryClientProvider client={qc}>{view}</QueryClientProvider>);
}

const tile = (label: string): HTMLElement => screen.getByTestId(`rate-${label}`);

beforeEach(() => {
  vi.clearAllMocks();
  api.connz.mockResolvedValue(connz());
  api.listStreams.mockResolvedValue({ streams: [] });
  api.ping.mockResolvedValue(450);
});

describe("MetricsView", () => {
  beforeEach(() => useUiStore.setState({ view: "metrics" }));

  it("shows server gauges with units, straight from /varz", async () => {
    serveVarz(varz());
    renderView(<MetricsView />);

    expect(await screen.findByText("1h 0m 13s")).toBeInTheDocument();
    // CPU is % of ONE core; the host share is spelled out.
    expect(screen.getByText("% of 1 core")).toBeInTheDocument();
    expect(screen.getByText("1.2% of 12 cores")).toBeInTheDocument();
    // mem is bytes: 22,458,368 B = 21.4 MiB (not KB, not MB).
    expect(screen.getByText("21.4")).toBeInTheDocument();
    expect(screen.getByText("MiB")).toBeInTheDocument();
    expect(screen.getByText("/ 1,000 max")).toBeInTheDocument();
    // 96 server-wide subscriptions, of which the listed clients hold 8.
    expect(screen.getByText("96")).toBeInTheDocument();
    expect(screen.getByText("8 held by 2 clients")).toBeInTheDocument();
    // JetStream usage against the configured limit.
    expect(screen.getByText("293 KiB")).toBeInTheDocument();
    expect(screen.getByText(/2\.0 GiB/)).toBeInTheDocument();
    // Totals are the server's client counters, not a /connz sum (which is 0 here).
    expect(screen.getByText("20,009 msgs since server start")).toBeInTheDocument();
    // No rate until a second snapshot exists.
    expect(within(tile("Messages in")).getByText("—")).toBeInTheDocument();
  });

  it("divides counter deltas by the server-clock interval", async () => {
    // +3000 msgs in, +4500 out, +300,000 B in over 1.5 s of server time.
    serveVarz(
      varz(),
      varz({
        now: "2026-12-09T16:42:16.500Z",
        inClientMsgs: 23009,
        outClientMsgs: 27931,
        inClientBytes: 414926,
        outClientBytes: 1388350,
      }),
    );
    renderView(<MetricsView />);

    await waitFor(() => expect(within(tile("Messages in")).getByText("2,000")).toBeInTheDocument(), { timeout: 3000 });
    expect(within(tile("Messages out")).getByText("3,000")).toBeInTheDocument();
    // 300,000 B / 1.5 s = 200,000 B/s = 195 KiB/s.
    expect(within(tile("Bytes in")).getByText("195")).toBeInTheDocument();
    expect(within(tile("Bytes in")).getByText("KiB/s")).toBeInTheDocument();
    expect(within(tile("Bytes out")).getByText("0")).toBeInTheDocument();
  });

  it("starts over after a server restart instead of showing a negative or zero rate", async () => {
    serveVarz(
      varz(),
      varz({ now: "2026-12-09T16:42:16Z", inClientMsgs: 21009 }),
      varz({ start: "2026-12-09T16:42:16.500Z", now: "2026-12-09T16:42:17Z", uptime: "0s", inClientMsgs: 3, outClientMsgs: 0, inClientBytes: 0, outClientBytes: 0 }),
    );
    renderView(<MetricsView />);

    await waitFor(() => expect(within(tile("Messages in")).getByText("1,000")).toBeInTheDocument(), { timeout: 3000 });
    await screen.findByText(/Server restarted/, {}, { timeout: 3000 });
    expect(within(tile("Messages in")).getByText("—")).toBeInTheDocument();
  });

  it("warns when the server lacks client-only counters", async () => {
    serveVarz(varz({ inClientMsgs: undefined, outClientMsgs: undefined, inClientBytes: undefined, outClientBytes: undefined }));
    renderView(<MetricsView />);
    expect(await screen.findByText(/does not report client-only counters/)).toBeInTheDocument();
  });

  it("explains what a metric means in its tooltip", async () => {
    serveVarz(varz());
    renderView(<MetricsView />);
    await screen.findByText("1h 0m 13s");
    expect(screen.getAllByRole("button", { name: "More info" }).length).toBeGreaterThanOrEqual(10);
  });
});

describe("OverviewView", () => {
  beforeEach(() => useUiStore.setState({ view: "overview" }));

  it("counts all connections and separates client from server-internal subscriptions", async () => {
    serveVarz(varz());
    api.connz.mockResolvedValue({ ...connz(2), total: 1500 });
    renderView(<OverviewView />);

    expect(await screen.findByText("8 held by clients, rest server-internal")).toBeInTheDocument();
    expect(screen.getByText("96")).toBeInTheDocument();
    expect(screen.getByText("55 accepted since start")).toBeInTheDocument();
    expect(screen.getByText(/Clients on this server \(1,500/)).toBeInTheDocument();
    expect(screen.getByText(/first 2 shown/)).toBeInTheDocument();
  });

  it("shows client traffic in and out separately, from server counters", async () => {
    serveVarz(varz(), varz({ now: "2026-12-09T16:42:16Z", inClientBytes: 114926 + 2048, outClientBytes: 1388350 + 6144 }));
    renderView(<OverviewView />);
    expect(await screen.findByText("2.0 KiB/s", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText("6.0 KiB/s")).toBeInTheDocument();
  });
});
