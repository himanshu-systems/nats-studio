import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "@/App";
import { ThemeProvider } from "@/lib/theme";
import { ActiveConnectionProvider } from "@/lib/activeConnection";
import { ConfirmProvider } from "@/components/ConfirmDialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import "@/lib/fonts";
import "@/index.css";
import { blockPageZoom } from "@/lib/noZoom";

blockPageZoom();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // IpcError carries `retriable`; the bindings layer will drive retry policy
      // off it in a later phase. For now, no blind retries.
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("root element not found");
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <ErrorBoundary what="NATS Studio">
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <ActiveConnectionProvider>
            <ConfirmProvider>
              <App />
            </ConfirmProvider>
          </ActiveConnectionProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
