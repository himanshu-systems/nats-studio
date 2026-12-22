import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionProfile, ConnectionSummary } from "@bindings";

const opts = { reconnectDelayMs: 2000, connectTimeoutMs: 5000, pingIntervalMs: 30000, noEcho: false };
const PROFILES: ConnectionProfile[] = [
  { id: "p1", name: "Local dev", servers: ["nats://127.0.0.1:4222"], auth: { kind: "none" }, options: opts },
  { id: "p2", name: "Secured cluster - alice", servers: ["nats://127.0.0.1:4223"], auth: { kind: "userPassword", data: { username: "alice" } }, options: opts },
  { id: "p4", name: "Staging", servers: ["tls://nats.staging.internal:4222"], auth: { kind: "creds", data: { credsPath: "/home/dev/staging.creds" } }, options: opts },
];
const info = { serverId: "S", serverName: "n1", version: "2.15.3", proto: 1, host: "0.0.0.0", port: 4222, maxPayload: 1048576, jetstream: true, authRequired: true, tlsRequired: false, clientId: 12, cluster: "studio-cluster" };
const CONNECTIONS: ConnectionSummary[] = [
  { authority: "READ_WRITE" as ConnectionSummary["authority"], connectionId: "c1", profileId: "p1", name: "Local dev", status: "connected" as ConnectionSummary["status"], serverInfo: { ...info, serverName: "dev", cluster: undefined } },
  { authority: "READ_WRITE" as ConnectionSummary["authority"], connectionId: "c2", profileId: "p2", name: "Secured cluster - alice", status: "connected" as ConnectionSummary["status"], serverInfo: info },
  { authority: "READ_WRITE" as ConnectionSummary["authority"], connectionId: "c4", profileId: "p4", name: "Staging", status: "failed" as ConnectionSummary["status"], lastError: "the server rejected the credentials: authorization violation" },
];

const api = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  deleteProfile: vi.fn(),
  identity: vi.fn(),
  setActiveId: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      connection: {
        ...real.ipc.connection,
        listProfiles: async () => ({ profiles: PROFILES }),
        connect: api.connect,
        disconnect: api.disconnect,
        deleteProfile: api.deleteProfile,
        identity: api.identity,
      },
    },
  };
});
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({
    connections: CONNECTIONS,
    active: CONNECTIONS[0],
    activeId: "c1",
    setActiveId: api.setActiveId,
    isConnected: true,
  }),
}));
vi.mock("../../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

import { ConnectionsView } from "./ConnectionsView";

function renderView(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConnectionsView />
    </QueryClientProvider>,
  );
}

async function open(name: string): Promise<void> {
  await userEvent.setup().click(await screen.findByRole("button", { name: new RegExp(`^${name}`) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.connect.mockResolvedValue({ ...CONNECTIONS[2], connectionId: "c9", status: "connected" });
  api.disconnect.mockResolvedValue(undefined);
  api.deleteProfile.mockResolvedValue(undefined);
  api.identity.mockResolvedValue({ source: "server", user: "alice", account: "APP", allowResponses: false, checks: [] });
});

describe("ConnectionsView", () => {
  it("opens on the active connection's profile", async () => {
    renderView();
    expect(await screen.findByRole("heading", { name: "Local dev" })).toBeInTheDocument();
    expect(screen.getByText("Connected. This is the active connection: every view works on it.")).toBeInTheDocument();
  });

  it("puts Edit profile first when the server rejected the login, and explains why", async () => {
    renderView();
    await open("Staging");
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("The server rejected the login.")).toBeInTheDocument();
    expect(within(alert).getByText(/Retrying with the same login won't help/)).toBeInTheDocument();
    expect(within(alert).getByText("the server rejected the credentials: authorization violation")).toBeInTheDocument();
    const [first] = screen.getAllByRole("button", { name: /Edit profile|Try again/ });
    expect(first).toHaveTextContent("Edit profile");
  });

  it("retries by replacing the failed connection, and makes the new one active", async () => {
    renderView();
    await open("Staging");
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.connect).toHaveBeenCalledWith("p4"));
    expect(api.disconnect).toHaveBeenCalledWith("c4");
    expect(api.disconnect.mock.invocationCallOrder[0]).toBeLessThan(api.connect.mock.invocationCallOrder[0]!);
    await waitFor(() => expect(api.setActiveId).toHaveBeenCalledWith("c9"));
  });

  it("shows the session, who the server says this is, and the CLI command for the same connection", async () => {
    renderView();
    await open("Secured cluster - alice");
    const loggedIn = (await screen.findByText("Logged in as")).nextElementSibling as HTMLElement;
    expect(await within(loggedIn).findByText("alice")).toBeInTheDocument();
    expect(within(loggedIn).getByText("APP")).toBeInTheDocument();
    expect(screen.getByText("studio-cluster")).toBeInTheDocument();
    expect(screen.getByText("1 MiB")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make active" })).toBeInTheDocument();
    expect(
      screen.getByText("nats context save secured-cluster-alice --server nats://127.0.0.1:4223 --user alice --password '<password>'"),
    ).toBeInTheDocument();
  });

  it("duplicates a profile into a new one, without its secrets", async () => {
    renderView();
    await open("Secured cluster - alice");
    await userEvent.setup().click(screen.getByRole("button", { name: "Duplicate profile" }));
    expect(screen.getByRole("heading", { name: 'New connection from "Secured cluster - alice"' })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Secured cluster - alice (copy)")).toBeInTheDocument();
    expect(screen.getByDisplayValue("alice")).toBeInTheDocument();
    expect(screen.getByText(/Secrets aren't copied/)).toBeInTheDocument();
  });

  it("closes a profile's connections before deleting it", async () => {
    renderView();
    await open("Secured cluster - alice");
    await userEvent.setup().click(screen.getByRole("button", { name: "Delete profile" }));
    await waitFor(() => expect(api.deleteProfile).toHaveBeenCalledWith("p2"));
    expect(api.disconnect).toHaveBeenCalledWith("c2");
    expect(api.disconnect.mock.invocationCallOrder[0]).toBeLessThan(api.deleteProfile.mock.invocationCallOrder[0]!);
  });
});
