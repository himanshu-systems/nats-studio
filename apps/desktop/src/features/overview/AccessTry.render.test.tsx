import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentitySource, NatsStudioError, type SessionIdentityDto, type SubStreamEvent } from "@bindings";

const api = vi.hoisted(() => ({ publish: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() }));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: {
      ...real.ipc,
      pubsub: { ...real.ipc.pubsub, publish: api.publish, subscribe: api.subscribe, unsubscribe: api.unsubscribe },
      jetstream: {
        ...real.ipc.jetstream,
        listStreams: async () => ({ streams: [] }),
        streamSubjects: async () => ({ subjects: [] }),
        listConsumers: async () => ({ consumers: [] }),
      },
    },
  };
});

/** The connection's access level, changed per test. */
const level = vi.hoisted(() => ({ authority: "READ_WRITE" }));
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: level.authority }] }),
}));

import { AccessTry } from "./AccessTry";

const alice = {
  source: IdentitySource.Server,
  user: "alice",
  account: "APP",
  publish: { allow: ["demo.>", "orders.>"], deny: [] },
  subscribe: { allow: ["demo.>", "orders.>", "_INBOX.>"], deny: [] },
  checks: [],
} as unknown as SessionIdentityDto;

const refusal = (op: string, subject: string): NatsStudioError =>
  new NatsStudioError({ code: "PERMISSION_DENIED", message: `The server refused ${op} to "${subject}"`, retriable: false, causes: [] } as never);

function renderBox(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AccessTry connId="conn-1" me={alice} />
    </QueryClientProvider>,
  );
}

const subjectBox = (): HTMLInputElement => screen.getByRole("combobox", { name: "Subject to try" });
const tries = (): HTMLElement => screen.getByRole("list", { name: "Access tries" });

describe("AccessTry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    level.authority = "READ_WRITE";
    api.unsubscribe.mockResolvedValue(undefined);
  });

  it("doesn't offer to publish on a read-only connection", () => {
    level.authority = "READ";
    renderBox();
    expect(screen.getByRole("button", { name: /Try publishing/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Try subscribing/ })).toBeEnabled();
  });

  it("starts on a subject the user may use, and publishes a marked empty message", async () => {
    api.publish.mockResolvedValue(undefined);
    renderBox();
    expect(subjectBox().value).toBe("demo.access-check");
    fireEvent.click(screen.getByRole("button", { name: /Try publishing/ }));
    await waitFor(() => expect(within(tries()).getByText(/Accepted, as your permissions say/)).toBeTruthy());
    expect(api.publish).toHaveBeenCalledWith(
      expect.objectContaining({ subject: "demo.access-check", payload: "", headers: [{ name: "Nats-Studio-Check", value: "access" }], confirmMs: 750 }),
    );
  });

  it("shows a refused publish with the server's words, as predicted", async () => {
    api.publish.mockRejectedValue(refusal("publish", "billing.x"));
    renderBox();
    fireEvent.change(subjectBox(), { target: { value: "billing.x" } });
    fireEvent.click(screen.getByRole("button", { name: /Try publishing/ }));
    const list = await waitFor(() => tries());
    await waitFor(() => expect(within(list).getByText(/refused by the server/)).toBeTruthy());
    expect(within(list).getByText("Refused, as your permissions say.")).toBeTruthy();
  });

  it("counts a subscription the server refuses after accepting it", async () => {
    api.subscribe.mockImplementation(async (_req: unknown, onEvent: (e: SubStreamEvent) => void) => {
      setTimeout(() => onEvent({ kind: "error", data: { code: "PERMISSION_DENIED", message: 'The server refused subscribe to "billing.>"', retriable: false, causes: [] } } as never), 20);
      return { subscriptionId: "s1" };
    });
    renderBox();
    fireEvent.change(subjectBox(), { target: { value: "billing.>" } });
    expect((screen.getByRole("button", { name: /Try publishing/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Try subscribing/ }));
    await waitFor(() => expect(within(tries()).getByText("Refused, as your permissions say.")).toBeTruthy(), { timeout: 2000 });
    expect(api.unsubscribe).toHaveBeenCalledWith("s1");
  });

  it("calls a timeout inconclusive rather than refused", async () => {
    api.publish.mockRejectedValue(new NatsStudioError({ code: "TIMEOUT", message: "timed out", retriable: true, causes: [] } as never));
    renderBox();
    fireEvent.click(screen.getByRole("button", { name: /Try publishing/ }));
    await waitFor(() => expect(within(tries()).getByText(/couldn't tell/)).toBeTruthy());
  });
});
