import type { ReactNode } from "react";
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

  if (!active || !isConnected) {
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
  return <>{children(active.connectionId)}</>;
}
