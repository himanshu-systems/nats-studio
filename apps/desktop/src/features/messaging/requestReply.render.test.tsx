// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { ErrorCode, NatsStudioError, PayloadEncoding, SavedRequestMode } from "@bindings";

const api = vi.hoisted(() => ({ request: vi.fn(), list: vi.fn() }));
vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      pubsub: { ...real.ipc.pubsub, request: api.request },
      savedRequests: { ...real.ipc.savedRequests, list: api.list },
    },
  };
});
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: "READ_WRITE" }] }),
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));
vi.mock("../../components/ConfirmDialog", () => ({ useConfirm: () => async () => true }));

import { RequestReplyView } from "./RequestReplyView";
import { SavedRequestsView } from "./SavedRequestsView";

const reply = { seq: 1, subject: "_INBOX.a", headers: [], payloadBase64: btoa("first answer"), size: 12, format: "text", compression: "none", preview: "first answer", ts: "" };
const gone = new NatsStudioError({ code: ErrorCode.NoResponders, message: "no responders", causes: [], retriable: false });

const open = (view: ReactNode): void => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{view}</QueryClientProvider>);
};

beforeEach(() => {
  vi.resetAllMocks(); // also drops replies queued by an earlier test
  api.list.mockResolvedValue({ requests: [] });
  api.request.mockResolvedValueOnce(reply).mockRejectedValue(gone);
});

describe("Request–Reply", () => {
  it("doesn't leave the last reply under a request that failed", async () => {
    open(<RequestReplyView />);
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText("first answer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    expect(await screen.findByText(/no responders/i)).toBeInTheDocument();
    expect(screen.queryByText("first answer")).not.toBeInTheDocument();
  });

  it("won't send with no time to wait", () => {
    open(<RequestReplyView />);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Send request" })).toBeDisabled();
    expect(screen.getByText("Give a time to wait, such as 2000.")).toBeInTheDocument();
  });
});

describe("Saved Requests", () => {
  it("doesn't leave the last reply on a card whose request then failed", async () => {
    api.list.mockResolvedValue({
      requests: [{ id: "r1", name: "Ping", subject: "svc.ping", mode: SavedRequestMode.Request, payload: "{}", encoding: PayloadEncoding.Utf8, headers: [], timeoutMs: 2000 }],
    });
    open(<SavedRequestsView />);
    fireEvent.click(await screen.findByRole("button", { name: "Fire" }));
    expect(await screen.findByText("first answer")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Fire" }));
    expect(await screen.findByText(/Nobody answered/)).toBeInTheDocument();
    expect(screen.queryByText("first answer")).not.toBeInTheDocument();
  });
});
