import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { BodyFormat, ErrorCode, NatsStudioError, PayloadEncoding, SavedRequestMode, type PublishRequest } from "@bindings";

const api = vi.hoisted(() => ({
  publish: vi.fn(),
  request: vi.fn(),
  listStreams: vi.fn(),
  identity: vi.fn(),
  listSaved: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      pubsub: { ...real.ipc.pubsub, publish: api.publish, request: api.request },
      jetstream: {
        ...real.ipc.jetstream,
        listStreams: api.listStreams,
        streamSubjects: async () => ({ subjects: [] }),
        listConsumers: async () => ({ consumers: [] }),
      },
      savedRequests: { ...real.ipc.savedRequests, list: api.listSaved },
      connection: {
        ...real.ipc.connection,
        identity: api.identity,
        listProfiles: async () => ({ profiles: [{ id: "p1", name: "Local dev", servers: ["nats://127.0.0.1:4222"], auth: { kind: "none" }, options: {} }] }),
      },
    },
  };
});
vi.mock("../../lib/activeConnection", () => {
  const info = { serverId: "S", serverName: "dev", version: "2.15.3", proto: 1, host: "0.0.0.0", port: 4222, maxPayload: 1048576, jetstream: true, authRequired: true, tlsRequired: false, clientId: 7 };
  const active = { connectionId: "conn-1", profileId: "p1", name: "Local dev", status: "connected", serverInfo: info };
  return { useActiveConnection: () => ({ activeId: "conn-1", active, connections: [active], isConnected: true }) };
});
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));
vi.mock("../../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

import { PublisherView } from "./PublisherView";

function renderView(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={qc}>
      <PublisherView />
    </QueryClientProvider>,
  );
}

const body = (): HTMLTextAreaElement => screen.getByRole("textbox", { name: "Body" });
const subject = (): HTMLInputElement => screen.getByRole("combobox", { name: "Subject" });
const sentLog = (): HTMLElement => screen.getByRole("log", { name: "Sent messages" });
const published = (): PublishRequest[] => api.publish.mock.calls.map((c) => c[0] as PublishRequest);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.publish.mockResolvedValue(undefined);
  api.listStreams.mockResolvedValue({ streams: [{ config: { name: "ORDERS", subjects: ["orders.>"] } }] });
  api.identity.mockResolvedValue({
    source: "server",
    user: "alice",
    account: "APP",
    publish: { allow: ["orders.>", "demo.>"], deny: [] },
    allowResponses: false,
    checks: [{ id: "replies", access: "yes", subject: "_INBOX.>" }],
  });
  api.listSaved.mockResolvedValue({ requests: [] });
});

describe("PublisherView", () => {
  it("calls the default template valid JSON and previews message 1 as sent", async () => {
    renderView();
    expect(screen.getByText("Valid JSON")).toBeInTheDocument();
    const preview = screen.getByText("Message as sent").closest("div")!.parentElement!;
    expect(within(preview).getByText("application/json")).toBeInTheDocument();
    expect(within(preview).getByText("added by Studio")).toBeInTheDocument();
    expect(within(preview).getByText(/"n": 1,/)).toBeInTheDocument();
  });

  it("points at a JSON mistake by line and column", () => {
    renderView();
    fireEvent.change(body(), { target: { value: '{\n  "a": 1,\n}' } });
    expect(screen.getByRole("button", { name: "Line 2, column 9" })).toBeInTheDocument();
    expect(screen.getByText(/comma before '}'/)).toBeInTheDocument();
  });

  it("sends a burst with each message's own {{seq}} and a header uuid that matches its body", async () => {
    renderView();
    fireEvent.change(body(), { target: { value: '{"id":"{{uuid}}","n":{{seq}}}' } });
    fireEvent.change(screen.getByRole("textbox", { name: "Headers" }), { target: { value: "Nats-Msg-Id: {{uuid}}" } });
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: /Publish 3/ }));

    await waitFor(() => expect(within(sentLog()).getByText(/Published 3 messages/)).toBeInTheDocument());
    const sent = published();
    expect(sent.map((p) => (JSON.parse(p.payload) as { n: number }).n)).toEqual([1, 2, 3]);
    for (const p of sent) {
      expect(p.headers.find((h) => h.name === "Nats-Msg-Id")!.value).toBe((JSON.parse(p.payload) as { id: string }).id);
    }
    // The first message waits for a refusal so a refused burst fails fast; so does the last.
    expect(sent.map((p) => p.confirmMs !== undefined)).toEqual([true, false, true]);
  });

  it("says where the stream stored it when asked to wait for one", async () => {
    api.request.mockResolvedValue({ payloadBase64: btoa('{"stream":"ORDERS","seq":42}'), preview: "" });
    renderView();
    fireEvent.change(subject(), { target: { value: "orders.new" } });
    expect(await screen.findByText("ORDERS")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /Wait for a stream to store it/ }));
    fireEvent.keyDown(body(), { key: "Enter", ctrlKey: true });

    expect(await within(sentLog()).findByText(/Stored in ORDERS as #42/)).toBeInTheDocument();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({ subject: "orders.new", timeoutMs: 2000 }));
    expect(api.publish).not.toHaveBeenCalled();
  });

  it("tells a slow stream from no stream at all when no confirmation comes", async () => {
    api.request.mockRejectedValue(new NatsStudioError({ code: ErrorCode.RequestTimeout, message: "request timed out", causes: [], retriable: true }));
    renderView();
    fireEvent.click(screen.getByRole("checkbox", { name: "Wait for a stream to store it" }));
    fireEvent.change(subject(), { target: { value: "orders.new" } });
    fireEvent.click(screen.getByRole("button", { name: /^Publish/ }));
    expect(await within(sentLog()).findByText(/No confirmation within 2 s/)).toBeInTheDocument();

    fireEvent.change(subject(), { target: { value: "billing.new" } });
    fireEvent.click(screen.getByRole("button", { name: /^Publish/ }));
    expect(await within(sentLog()).findByText("No stream stores this subject")).toBeInTheDocument();
    expect(within(sentLog()).getByText(/nothing keeps it/)).toBeInTheDocument();
  });

  it("warns before sending to a subject this user may not publish to, and blocks wildcards", async () => {
    renderView();
    fireEvent.change(subject(), { target: { value: "billing.new" } });
    expect(await screen.findByText(/alice may not publish to/)).toBeInTheDocument();
    fireEvent.change(subject(), { target: { value: "orders.*" } });
    // Under the subject, and in the preview saying why Publish is off.
    expect(screen.getAllByText(/wildcards, for subscribing/)).toHaveLength(2);
    expect(screen.getByRole("button", { name: /^Publish/ })).toBeDisabled();
  });

  it("flags an undefined placeholder and adds it as a variable in one click", () => {
    renderView();
    fireEvent.change(body(), { target: { value: '{"order":"{{orderId}}"}' } });
    expect(screen.getByText(/isn't defined, so it's sent as nothing/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add it as a variable" }));
    expect(screen.getByRole("textbox", { name: "Variable 1 name" })).toHaveValue("orderId");
    expect(screen.getByRole("textbox", { name: "Variable 1 name" })).toHaveFocus();
    expect(screen.queryByText(/isn't defined/)).not.toBeInTheDocument();
  });

  it("keeps a failed send in the list with what to do about it, and loads a past send back", async () => {
    api.publish.mockRejectedValueOnce(new Error("boom"));
    renderView();
    fireEvent.keyDown(body(), { key: "Enter", ctrlKey: true });
    expect(await within(sentLog()).findByText("boom")).toBeInTheDocument();

    fireEvent.change(subject(), { target: { value: "demo.other" } });
    fireEvent.click(within(sentLog()).getByRole("button", { name: "Load into the form" }));
    expect(subject()).toHaveValue("demo.subject");
  });

  it("restores a template's body format when it is loaded", async () => {
    api.listSaved.mockResolvedValue({
      requests: [
        { id: "t1", name: "Packed order", subject: "orders.packed", mode: SavedRequestMode.Publish, payload: '{"id":1}', encoding: PayloadEncoding.Utf8, headers: [], timeoutMs: 0, format: BodyFormat.Msgpack },
      ],
    });
    renderView();
    fireEvent.click(await screen.findByText("Load a template…"));
    fireEvent.click(await screen.findByText("Packed order"));
    expect(subject()).toHaveValue("orders.packed");
    expect(screen.getByText("MessagePack")).toBeInTheDocument();
    expect(screen.getByText("No unsaved changes")).toBeInTheDocument();
  });
});
