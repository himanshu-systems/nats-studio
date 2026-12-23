import { useState, type ReactNode } from "react";
import { ConnectionStatus } from "@bindings";
import { accessFor } from "../lib/access";
import { useActiveConnection } from "../lib/activeConnection";
import { useUiStore } from "../lib/uiStore";
import { Button, EmptyState } from "./ui";

/**
 * Gate for connection-scoped features: renders `children` with the active
 * connection id only when one is connected, otherwise a prompt to connect.
 * `needsRead` is for views that are nothing but data: a write-only connection
 * gets an explanation instead.
 */
export function RequireConnection({
  needsRead = false,
  children,
}: {
  needsRead?: boolean;
  children: (connectionId: string) => ReactNode;
}): JSX.Element {
  const { active, isConnected } = useActiveConnection();
  const setView = useUiStore((s) => s.setView);
  // Once a page has been shown for a connection it stays while that connection
  // exists. A dropped link reconnects by itself, and unmounting the page would
  // throw away captured messages, subscriptions and half-typed input.
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (active && isConnected && shownFor !== active.connectionId) setShownFor(active.connectionId);

  if (!active || !(isConnected || shownFor === active.connectionId)) {
    return (
      <EmptyState
        icon="link"
        title="No active connection"
        action={
          <Button icon="link" onClick={() => setView("connections")}>
            Go to Connections
          </Button>
        }
      >
        This feature works on a live connection. Connect to a NATS server, then pick it from the
        connection switcher in the top bar.
      </EmptyState>
    );
  }
  const { readBlocked } = accessFor(active.authority);
  if (needsRead && readBlocked) {
    return (
      <EmptyState
        icon="alert"
        title="Write-only connection"
        action={
          <Button icon="link" onClick={() => setView("connections")}>
            Go to Connections
          </Button>
        }
      >
        This view shows data, which this connection's access level doesn't allow. {readBlocked}
      </EmptyState>
    );
  }
  return (
    <div className="flex h-full flex-col">
      {!isConnected && (
        <p role="status" className="shrink-0 border-b border-warning/30 bg-warning/10 px-4 py-2 text-xs text-content">
          {active.status === ConnectionStatus.Reconnecting
            ? "Connection lost. Reconnecting… What you see here may be out of date."
            : "This connection is down. What you see here is from before."}
        </p>
      )}
      <div className="min-h-0 flex-1">{children(active.connectionId)}</div>
    </div>
  );
}
