import { Environment } from "@bindings";
import { useEffect, useState, type JSX } from "react";
import { useUiStore } from "@/lib/uiStore";
import { ConnectionScope, useActiveConnection } from "@/lib/activeConnection";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { InFront } from "@/lib/inFront";
import { useLiveEvents } from "@/lib/liveEvents";
import { useStartupUpdateCheck } from "@/lib/updates";
import { PermissionNotices } from "@/components/PermissionNotices";
import { findNavItem } from "@/nav";
import { instanceKey, isScoped, keepInstances, type Instance } from "@/lib/viewInstances";
import { cx } from "@/components/ui";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import { ComingSoon } from "@/components/ComingSoon";
import { OverviewView } from "@/features/overview/OverviewView";
import { ConnectionsView } from "@/features/connections/ConnectionsView";
import { PublisherView } from "@/features/messaging/PublisherView";
import { RequestReplyView } from "@/features/messaging/RequestReplyView";
import { SavedRequestsView } from "@/features/messaging/SavedRequestsView";
import { LiveTailView } from "@/features/messaging/LiveTailView";
import { SessionRecorderView } from "@/features/messaging/SessionRecorderView";
import { StreamsView } from "@/features/jetstream/StreamsView";
import { ConsumersView } from "@/features/jetstream/ConsumersView";
import { KvView } from "@/features/jetstream/KvView";
import { ObjectStoreView } from "@/features/jetstream/ObjectStoreView";
import { MessageBrowserView } from "@/features/jetstream/MessageBrowserView";
import { ConsumerLabView } from "@/features/jetstream/ConsumerLabView";
import { SubjectCheckView } from "@/features/messaging/SubjectCheckView";
import { MetricsView } from "@/features/monitoring/MetricsView";
import { ServicesView } from "@/features/services/ServicesView";
import { DlqView } from "@/features/admin/DlqView";

/** Render the feature view for the active nav id (falling back to a scaffold). */
function renderView(view: string): JSX.Element {
  switch (view) {
    case "overview":
      return <OverviewView />;
    case "connections":
      return <ConnectionsView />;
    case "streams":
      return <StreamsView />;
    case "consumers":
      return <ConsumersView />;
    case "kv":
      return <KvView />;
    case "objectstore":
      return <ObjectStoreView />;
    case "livetail":
      return <LiveTailView />;
    case "subjectcheck":
      return <SubjectCheckView />;
    case "publisher":
      return <PublisherView />;
    case "requestreply":
      return <RequestReplyView />;
    case "saved-requests":
      return <SavedRequestsView />;
    case "browser":
      return <MessageBrowserView />;
    case "consumerlab":
      return <ConsumerLabView />;
    case "dlq":
      return <DlqView />;
    case "sessions":
      return <SessionRecorderView />;
    case "metrics":
      return <MetricsView />;
    case "services":
      return <ServicesView />;
    default: {
      const item = findNavItem(view);
      return item ? <ComingSoon item={item} /> : <OverviewView />;
    }
  }
}

/** One view, pinned to its connection and fenced off from the rest of the app. */
function ViewInstance({ view, connectionId }: Instance): JSX.Element {
  const item = findNavItem(view);
  const page = <ErrorBoundary what={item?.label ?? "This page"}>{renderView(view)}</ErrorBoundary>;
  return isScoped(view) ? <ConnectionScope connectionId={connectionId}>{page}</ConnectionScope> : page;
}

/**
 * Application shell: sidebar navigation + top bar + the active feature view.
 *
 * Views are kept alive: once visited, each (view × connection) instance stays
 * mounted and is merely hidden when inactive, so state persists across tab
 * navigation — Dead Letters keeps listening, Live Tail keeps its messages,
 * forms keep their input. Switching the active connection still gives
 * connection-scoped views their own isolated instance.
 */
export default function App(): JSX.Element {
  useLiveEvents();
  useStartupUpdateCheck();
  const view = useUiStore((s) => s.view);
  const { active, activeId, connections } = useActiveConnection();
  const activeKey = instanceKey(view, activeId);
  const activeInstance: Instance = { view, connectionId: isScoped(view) ? activeId : null };

  // Remember every instance we've shown, so it stays mounted (hidden) afterward,
  // until its connection is closed.
  const [mounted, setMounted] = useState<Record<string, Instance>>({ [activeKey]: activeInstance });
  useEffect(() => {
    setMounted((m) => keepInstances(m, activeKey, activeInstance, connections.map((c) => c.connectionId)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- activeInstance follows activeKey
  }, [activeKey, connections]);

  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        {active?.environment === Environment.Production && (
          <p role="status" className="border-b border-danger/40 bg-danger/10 px-4 py-1 text-center text-xs text-content">
            <strong className="text-danger">Production:</strong> you are working on “{active.name}”.
          </p>
        )}
        <main className="relative min-h-0 flex-1 overflow-hidden">
          {Object.entries(mounted).map(([key, instance]) => (
            <div
              key={key}
              className={cx("absolute inset-0 overflow-auto", key === activeKey ? "animate-fade-in" : "hidden")}
            >
              <InFront.Provider value={key === activeKey}>
                <ViewInstance {...instance} />
              </InFront.Provider>
            </div>
          ))}
          <PermissionNotices />
        </main>
      </div>
    </div>
  );
}
