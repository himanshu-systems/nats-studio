import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, EmptyState } from "./ui";

/**
 * Keeps a rendering error from blanking the window: React removes everything up
 * to the nearest boundary, and with none that's the whole app.
 */
export class ErrorBoundary extends Component<{ what: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    return (
      <EmptyState
        icon="alert"
        title={`${this.props.what} ran into a problem`}
        action={
          <div className="flex gap-2">
            <Button icon="replay" onClick={() => this.setState({ error: null })}>
              Try again
            </Button>
            <Button variant="outline" onClick={() => window.location.reload()}>
              Reload the app
            </Button>
          </div>
        }
      >
        <span className="break-words font-mono text-xs">{error.message}</span>
      </EmptyState>
    );
  }
}
