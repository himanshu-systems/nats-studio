import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode, JSX } from "react";
import { type ConnInfoDto, type ConnzDto, type VarzDto } from "@bindings";

const api = vi.hoisted(() => ({
  varz: vi.fn(),
  connz: vi.fn(),
  listStreams: vi.fn(),
  ping: vi.fn(),
  identity: vi.fn(),
}));
/** The active connection's state, changed per test. */
const activeState = vi.hoisted(() => ({
  status: "connected",
  lastError: undefined as string | undefined,
  authority: "READ_WRITE",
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
      connection: {
        ...real.ipc.connection,
        ping: api.ping,
        identity: api.identity,
        listProfiles: async () => ({
          profiles: [{ id: "p1", name: "Local dev", servers: ["nats://127.0.0.1:4222"], auth: { kind: "none" }, options: {} }],
        }),
      },
    },
  };
});
/** The monitoring URL and whether the profile sets it, changed per test. */
const monitorState = vi.hoisted(() => ({ url: "http://localhost:8222", isCustom: true }));
vi.mock("../../lib/monitorUrl", () => ({ useMonitorUrl: () => ({ ...monitorState }) }));
vi.mock("../../lib/activeConnection", () => {
  const info = { serverId: "S", serverName: "nats-studio-dev", version: "2.15.3", proto: 1, host: "0.0.0.0", port: 4222, maxPayload: 1, jetstream: true, authRequired: true, tlsRequired: false, clientId: 100 };
  return {
    useActiveConnection: () => {
      const active = { connectionId: "conn-1", profileId: "p1", name: "Local dev", serverInfo: info, ...activeState };
      return { activeId: "conn-1", active, connections: [active], isConnected: activeState.status === "connected" };
    },
  };
});
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { useUiStore } from "../../lib/uiStore";
import { InFront } from "../../lib/inFront";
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

const conn100 = (over: Partial<ConnInfoDto> = {}): ConnInfoDto => conn(100, over);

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
  activeState.status = "connected";
  activeState.lastError = undefined;
  activeState.authority = "READ_WRITE";
  monitorState.isCustom = true;
  api.connz.mockResolvedValue(connz());
  api.listStreams.mockResolvedValue({ streams: [] });
  api.ping.mockResolvedValue(450);
  api.identity.mockResolvedValue({ source: "server", user: "app", account: "APP", allowResponses: false, checks: [] });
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

  it("does not count zero clients before the client list has been read", async () => {
    api.connz.mockReturnValue(new Promise(() => {}));
    renderView(<MetricsView />);
    expect(await screen.findByText("Reading clients…")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Clients \(0\)|No client connections/);
  });

  it("explains what a metric means in its tooltip", async () => {
    serveVarz(varz());
    renderView(<MetricsView />);
    await screen.findByText("1h 0m 13s");
    expect(screen.getAllByRole("button", { name: "More info" }).length).toBeGreaterThanOrEqual(10);
  });
});

describe("MetricsView in the background", () => {
  it("asks the server nothing while another page is on screen", async () => {
    useUiStore.setState({ view: "metrics" }); // another connection's Metrics page
    serveVarz(varz());
    renderView(
      <InFront.Provider value={false}>
        <MetricsView />
      </InFront.Provider>,
    );
    await new Promise((done) => setTimeout(done, 50));
    expect(api.varz).not.toHaveBeenCalled();
  });
});

describe("MetricsView, which server and which client", () => {
  beforeEach(() => useUiStore.setState({ view: "metrics", profileToEdit: null }));

  it("hides a guessed endpoint's numbers when it answers as another server, and offers to set the URL", async () => {
    monitorState.isCustom = false;
    serveVarz(varz({ serverName: "n1" }));
    renderView(<MetricsView />);

    expect(await screen.findByText("The assumed monitoring endpoint is another server")).toBeInTheDocument();
    expect(screen.queryByText("Client traffic")).not.toBeInTheDocument();
    expect(api.connz).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Set monitoring URL" }));
    expect(useUiStore.getState().profileToEdit).toEqual({ id: "p1", field: "monitorUrl" });
  });

  it("shows an endpoint set on purpose, named, even when it is another server", async () => {
    serveVarz(varz({ serverName: "n2" }));
    renderView(<MetricsView />);

    expect(await screen.findByText(/Showing n2, not the server you're connected to/)).toBeInTheDocument();
    expect(screen.getByText("Client traffic")).toBeInTheDocument();
  });

  it("lists clients by live traffic, marks this connection, and shows a client's subscriptions", async () => {
    serveVarz(varz());
    const snap = (now: string, n: number): ConnzDto => ({
      now,
      numConnections: 2,
      total: 2,
      connections: [
        conn100({ name: "nats-studio", account: "APP", authorizedUser: "app" }),
        conn(101, { name: "orders-svc", inMsgs: n, subscriptionsList: ["orders.>", "_INBOX.abc.*"] }),
      ],
    });
    let i = 0;
    api.connz.mockImplementation(async () => (i++ === 0 ? snap("2026-12-09T16:42:15Z", 1000) : snap("2026-12-09T16:42:17Z", 1500)));
    renderView(<MetricsView />);

    const table = await screen.findByRole("table");
    // 500 msgs over 2 s of server time.
    await waitFor(() => expect(within(table).getByText("250")).toBeInTheDocument(), { timeout: 3000 });
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent("orders-svc");
    expect(within(table).getByText("You")).toBeInTheDocument();
    expect(within(table).getByText("APP / app")).toBeInTheDocument();

    fireEvent.click(within(table).getByRole("button", { name: /orders-svc/ }));
    expect(table).toHaveTextContent("orders.>");
    expect(within(table).getByText("_INBOX.abc.*")).toBeInTheDocument();
  });

  it("says what to do when nothing answers", async () => {
    monitorState.isCustom = false;
    api.varz.mockRejectedValue(new Error("connection refused"));
    renderView(<MetricsView />);

    expect(await screen.findByText("Nothing answers at http://localhost:8222")).toBeInTheDocument();
    expect(screen.getByText(/That address is a guess/)).toBeInTheDocument();
    expect(screen.getByText("connection refused")).toBeInTheDocument();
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

  it("says who you are, what you may publish and subscribe to, and what that rules out", async () => {
    serveVarz(varz());
    api.identity.mockResolvedValue({
      source: "server",
      user: "alice",
      account: "APP",
      serverName: "n1",
      publish: { allow: ["orders.>", "$JS.API.STREAM.LIST", "$JS.API.STREAM.INFO.>", "$JS.ACK.>"], deny: ["orders.admin.>"] },
      subscribe: { allow: ["orders.>", "_INBOX.>"], deny: [] },
      allowResponses: false,
      checks: [
        { id: "streams.list", access: "yes", subject: "$JS.API.STREAM.LIST" },
        { id: "streams.create", access: "no", subject: "$JS.API.STREAM.CREATE.*" },
      ],
    });
    renderView(<OverviewView />);

    expect(await screen.findByText("alice")).toBeInTheDocument();
    expect(screen.getByText("APP")).toBeInTheDocument();
    expect(screen.getAllByText((_, el) => el?.tagName === "CODE" && el.textContent === "orders.>")).toHaveLength(2);
    expect(screen.getByText((_, el) => el?.tagName === "CODE" && el.textContent === "orders.admin.>")).toBeInTheDocument(); // denied
    // JetStream API and internal subjects are folded away, counted.
    expect(screen.getByText("and 2 JetStream API and 1 internal subjects")).toBeInTheDocument();
    expect(screen.getByText("See streams")).toBeInTheDocument();
    expect(screen.getByText("Create streams")).toBeInTheDocument();
    expect(screen.getByText("$JS.API.STREAM.CREATE.*")).toBeInTheDocument(); // what's missing
  });

  it("says why when the server won't tell who you are", async () => {
    serveVarz(varz());
    api.identity.mockResolvedValue({
      source: "unknown",
      allowResponses: false,
      checks: [],
      reason: "The server didn't answer $SYS.REQ.USER.INFO. It needs NATS 2.10 or later.",
    });
    renderView(<OverviewView />);
    expect(await screen.findByText("The server didn't say who you are.")).toBeInTheDocument();
    expect(screen.getByText(/needs NATS 2\.10 or later/)).toBeInTheDocument();
  });

  it("marks this app's own connection among the server's clients", async () => {
    serveVarz(varz());
    api.connz.mockResolvedValue({ ...connz(2), connections: [conn100({ rtt: "1.2ms" }), conn100({ cid: 101 })] });
    renderView(<OverviewView />);
    expect(await screen.findByText("You")).toBeInTheDocument();
    expect(screen.getAllByText("1.2ms").length).toBeGreaterThan(0); // the server-measured round trip
  });

  it("does not report zero clients before the client list has been read", async () => {
    api.connz.mockReturnValue(new Promise(() => {}));
    renderView(<OverviewView />);
    expect(await screen.findByText("Reading clients…")).toBeInTheDocument();
    expect(screen.queryByText("No client connections reported.")).not.toBeInTheDocument();
  });

  it("says when the client list could not be read", async () => {
    api.connz.mockRejectedValue(new Error("403"));
    renderView(<OverviewView />);
    expect(await screen.findByText("Couldn't read the client list (/connz).")).toBeInTheDocument();
    expect(screen.queryByText("No client connections reported.")).not.toBeInTheDocument();
  });

  it("hides another server's numbers when the monitoring URL answers as a different server", async () => {
    serveVarz(varz({ serverName: "some-other-server" }));
    renderView(<OverviewView />);
    expect(await screen.findByText("Monitoring shows another server")).toBeInTheDocument();
    expect(screen.getByText("some-other-server")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set monitoring URL" })).toBeInTheDocument();
    expect(screen.queryByText(/Clients on this server/)).not.toBeInTheDocument();
    expect(api.connz).not.toHaveBeenCalled();
  });

  it("explains a failed connection instead of an empty dashboard", async () => {
    activeState.status = "failed";
    activeState.lastError = "the server rejected the credentials: authorization violation";
    renderView(<OverviewView />);
    expect(screen.getByText("The server rejected the login.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Connections" })).toBeInTheDocument();
    expect(api.varz).not.toHaveBeenCalled();
  });
});

describe("Monitoring on a write-only connection (ADR-0020)", () => {
  beforeEach(() => {
    activeState.authority = "WRITE";
    api.varz.mockResolvedValue(varz());
  });

  it("never asks the server for figures on the Metrics view", () => {
    useUiStore.setState({ view: "metrics" });
    renderView(<MetricsView />);
    expect(screen.getByText("Write-only connection")).toBeInTheDocument();
    expect(api.varz).not.toHaveBeenCalled();
    expect(api.connz).not.toHaveBeenCalled();
  });

  it("says monitoring is off on the Overview", async () => {
    useUiStore.setState({ view: "overview" });
    renderView(<OverviewView />);
    expect(await screen.findByText("Monitoring is off")).toBeInTheDocument();
    expect(api.varz).not.toHaveBeenCalled();
  });
});
