import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type JSX } from "react";
import { useQuery } from "@tanstack/react-query";
import { ConnectionStatus, Environment, ipc, type ConnectionSummary } from "@bindings";
import { CONNECTIONS_KEY } from "./liveEvents";
import { ProductionContext } from "./production";

interface ActiveConnectionValue {
  /** All live connections (any status). */
  connections: ConnectionSummary[];
  /** The connection every feature view is currently scoped to. */
  active: ConnectionSummary | null;
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  isConnected: boolean;
}

const Ctx = createContext<ActiveConnectionValue | null>(null);

/**
 * Holds the *active* connection — the workspace's isolation boundary. Every
 * feature operates on this one connection; switching it (via the top-bar
 * switcher) re-scopes the whole workspace. The content area is keyed by
 * `activeId`, so each connection gets its own fresh, isolated view state.
 */
export function ActiveConnectionProvider({ children }: { children: ReactNode }): JSX.Element {
  const { data } = useQuery({
    queryKey: CONNECTIONS_KEY,
    queryFn: () => ipc.connection.list(),
    refetchInterval: 5000,
  });
  const connections = useMemo(() => data?.connections ?? [], [data]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // The active id, once a list has shown it.
  const listed = useRef<string | null>(null);

  // Keep the selection valid; prefer a connected one when (re)selecting.
  useEffect(() => {
    if (connections.some((c) => c.connectionId === activeId)) {
      listed.current = activeId;
      return;
    }
    // A connect returns its id before the list includes it. That choice waits
    // for the list: replacing it would leave the user on the previous server.
    if (activeId !== null && listed.current !== activeId) return;
    const fallback = connections.find((c) => c.status === ConnectionStatus.Connected) ?? connections[0];
    // Only if nothing has been chosen since this list was rendered.
    setActiveId((current) => (current === activeId ? (fallback?.connectionId ?? null) : current));
  }, [connections, activeId]);

  const active = connections.find((c) => c.connectionId === activeId) ?? null;
  const value: ActiveConnectionValue = {
    connections,
    active,
    activeId,
    setActiveId,
    isConnected: active?.status === ConnectionStatus.Connected,
  };

  return (
    <Ctx.Provider value={value}>
      <ProductionContext.Provider value={value.active?.environment === Environment.Production}>{children}</ProductionContext.Provider>
    </Ctx.Provider>
  );
}

/**
 * Pins everything below to one connection. Pages stay mounted in the background,
 * and without this a hidden page would follow whichever connection is active and
 * mix its own state with another server's.
 */
export function ConnectionScope({ connectionId, children }: { connectionId: string | null; children: ReactNode }): JSX.Element {
  const all = useActiveConnection();
  const active = all.connections.find((c) => c.connectionId === connectionId) ?? null;
  const value: ActiveConnectionValue = {
    ...all,
    active,
    activeId: connectionId,
    isConnected: active?.status === ConnectionStatus.Connected,
  };
  return (
    <Ctx.Provider value={value}>
      <ProductionContext.Provider value={value.active?.environment === Environment.Production}>{children}</ProductionContext.Provider>
    </Ctx.Provider>
  );
}

export function useActiveConnection(): ActiveConnectionValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useActiveConnection must be used within an ActiveConnectionProvider");
  return ctx;
}
