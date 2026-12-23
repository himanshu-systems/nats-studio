import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const api = vi.hoisted(() => ({
  listStreams: vi.fn(),
  listConsumers: vi.fn(),
  streamSubjects: vi.fn(),
  varz: vi.fn(),
  connz: vi.fn(),
  listProfiles: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      jetstream: { ...real.ipc.jetstream, ...api },
      monitor: { varz: api.varz, connz: api.connz },
      connection: { ...real.ipc.connection, listProfiles: api.listProfiles },
    },
  };
});
const conn = vi.hoisted(() => ({ authority: "READ_WRITE" }));
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => {
    const active = {
      connectionId: "conn-1",
      profileId: "p1",
      authority: conn.authority,
      serverInfo: { serverName: "nats-1", clientId: 9, jetstream: true },
    };
    return { active, activeId: "conn-1", connections: [active] };
  },
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { useUiStore } from "../../lib/uiStore";
import { SubjectCheckView } from "./SubjectCheckView";

async function check(subject: string): Promise<void> {
  const user = userEvent.setup();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SubjectCheckView />
    </QueryClientProvider>,
  );
  await user.type(screen.getByRole("combobox", { name: "Subject" }), subject);
  await user.click(screen.getByRole("button", { name: "Check" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  conn.authority = "READ_WRITE";
  useUiStore.setState({ view: "subjectcheck" });
  api.listProfiles.mockResolvedValue({ profiles: [{ id: "p1", servers: ["nats://localhost:4222"] }] });
  api.varz.mockResolvedValue({ serverName: "nats-1" });
  api.connz.mockResolvedValue({
    total: 1,
    connections: [{ cid: 5, name: "billing", subscriptionsDetail: [{ subject: "orders.*", queue: "workers" }] }],
  });
  api.listStreams.mockResolvedValue({ streams: [{ config: { name: "ORDERS", subjects: ["orders.>"] }, state: {} }] });
  api.listConsumers.mockResolvedValue({
    consumers: [
      { name: "shipper", isPull: true, paused: true },
      { name: "eu-only", isPull: true, filterSubject: "orders.eu" },
    ],
  });
  api.streamSubjects.mockResolvedValue({ subjects: [{ subject: "orders.new", messages: 12 }], truncated: false });
});

describe("Subject Checker", () => {
  it("shows subscribers, storing streams and the consumers that would deliver", async () => {
    await check("orders.new");
    expect(await screen.findByText("billing")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Stored by ORDERS. One member of a queue group gets it.");
    expect(screen.getByText("workers")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "shipper" })).toBeInTheDocument();
    expect(screen.getByText("paused")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "eu-only" })).not.toBeInTheDocument();
    expect(await screen.findByText(/12 stored now/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("ns.recentSubjects")!)).toContain("orders.new");
  });

  it("warns when nothing would receive it", async () => {
    await check("payments.new");
    expect(await screen.findByText(/Nothing would receive a message on this right now/)).toBeInTheDocument();
  });

  it("doesn't say nothing would receive it when another account is listening", async () => {
    api.connz.mockResolvedValue({
      total: 2,
      connections: [
        { cid: 9, account: "APP", subscriptionsDetail: [] },
        { cid: 5, name: "billing", account: "OTHER", subscriptionsDetail: [{ subject: "shared.*" }] },
      ],
    });
    await check("shared.lonely");
    expect(await screen.findByText("billing")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Not stored. No client in this account is subscribed. 1 subscription in another account would get it only if the subject is shared with that account.",
    );
    expect(screen.queryByText(/Nothing would receive/)).not.toBeInTheDocument();
  });

  it("reads the server again when Check is pressed a second time", async () => {
    await check("payments.new");
    expect(await screen.findByText(/Nothing would receive/)).toBeInTheDocument();
    api.listStreams.mockResolvedValue({ streams: [{ config: { name: "PAYMENTS", subjects: ["payments.>"] }, state: {} }] });
    await userEvent.setup().click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByRole("button", { name: "PAYMENTS" })).toBeInTheDocument();
  });

  it("doesn't list another server's clients", async () => {
    api.varz.mockResolvedValue({ serverName: "nats-2" });
    await check("orders.new");
    expect(await screen.findByText(/answers for a different server \(nats-2\)/)).toBeInTheDocument();
    expect(api.connz).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Subscribers unknown");
  });

  it("hides subscribers from a write-only connection but still shows streams", async () => {
    conn.authority = "WRITE";
    await check("orders.new");
    expect(await screen.findByText(/^Hidden:/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "ORDERS" })).toBeInTheDocument();
    expect(api.varz).not.toHaveBeenCalled();
  });
});
