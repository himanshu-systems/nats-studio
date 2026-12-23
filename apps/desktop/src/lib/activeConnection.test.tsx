import { act, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionStatus, ipc, type ConnectionSummary } from "@bindings";
import { ActiveConnectionProvider, useActiveConnection } from "./activeConnection";
import { CONNECTIONS_KEY } from "./liveEvents";

const conn = (id: string) => ({ connectionId: id, name: id, status: ConnectionStatus.Connected }) as ConnectionSummary;

describe("the active connection", () => {
  let qc: QueryClient;
  let choose: (id: string) => void;

  /** Chosen by a child's effect, which runs before the provider's own. */
  let whenOnlyOther: string | null;

  function Probe() {
    const { activeId, setActiveId, connections } = useActiveConnection();
    choose = setActiveId;
    useEffect(() => {
      if (whenOnlyOther && connections.length === 1 && connections[0]?.connectionId === "other") setActiveId(whenOnlyOther);
    }, [connections, setActiveId]);
    return (
      <>
        <span data-testid="active">{activeId ?? "none"}</span>
        <span data-testid="listed">{connections.map((c) => c.connectionId).join()}</span>
      </>
    );
  }

  /** Give the provider a new list, and wait until it has rendered it. */
  const list = async (...ids: string[]) => {
    act(() => void qc.setQueryData(CONNECTIONS_KEY, { connections: ids.map(conn) }));
    await waitFor(() => expect(screen.getByTestId("listed").textContent).toBe(ids.join()));
  };
  const active = () => screen.getByTestId("active").textContent;

  beforeEach(async () => {
    whenOnlyOther = null;
    vi.spyOn(ipc.connection, "list").mockResolvedValue({ connections: [conn("first")] });
    qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ActiveConnectionProvider>
          <Probe />
        </ActiveConnectionProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(active()).toBe("first"));
  });

  it("keeps a new connection chosen before the list has caught up with it", async () => {
    // A connect returns the new id while the list still shows only the old one.
    act(() => choose("second"));
    expect(active()).toBe("second");
    await list("first");
    expect(active()).toBe("second");
    await list("first", "second");
    expect(active()).toBe("second");
  });

  it("doesn't overrule a choice made while it was replacing the old one", async () => {
    // Reconnecting closes the old connection; the new one is chosen in the same pass.
    whenOnlyOther = "second";
    await list("other");
    expect(active()).toBe("second");
    await list("other", "second");
    expect(active()).toBe("second");
  });

  it("falls back once the chosen connection has been closed", async () => {
    await list("first", "second");
    act(() => choose("second"));
    await list("first");
    await waitFor(() => expect(active()).toBe("first"));
    await list();
    await waitFor(() => expect(active()).toBe("none"));
  });
});
