import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const api = vi.hoisted(() => ({ listObjectBuckets: vi.fn(), listObjects: vi.fn(), objectCreateBucket: vi.fn() }));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return { ...real, ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...api } } };
});
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: "READ_WRITE" }] }),
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { ConfirmProvider } from "../../components/ConfirmDialog";
import { ObjectStoreView } from "./ObjectStoreView";

function show(): void {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider>
        <ObjectStoreView />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.innerWidth = 1400;
  api.listObjectBuckets.mockResolvedValue({ buckets: [] });
  api.objectCreateBucket.mockResolvedValue({});
});

describe("creating an object bucket", () => {
  it("takes a TTL written as a duration", async () => {
    const user = userEvent.setup();
    show();
    await user.type(screen.getByLabelText(/^Bucket name/), "assets");
    await user.type(screen.getByLabelText(/^TTL/), "7d");
    await user.click(screen.getByRole("button", { name: "Create bucket" }));
    await waitFor(() =>
      expect(api.objectCreateBucket).toHaveBeenCalledWith(
        expect.objectContaining({ bucket: "assets", ttlSeconds: 7 * 86_400 }),
      ),
    );
  });

  it("says what it cannot read, and creates nothing from it", async () => {
    const user = userEvent.setup();
    show();
    const create = screen.getByRole("button", { name: "Create bucket" });
    await user.type(screen.getByLabelText(/^Bucket name/), "my assets");
    expect(create).toBeDisabled();
    expect(screen.getByText("Letters, digits, - and _ only.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText(/^Bucket name/));
    await user.type(screen.getByLabelText(/^Bucket name/), "assets");
    await user.type(screen.getByLabelText(/^TTL/), "soon");
    expect(create).toBeDisabled();
    expect(screen.getByText(/Not a valid duration/)).toBeInTheDocument();
    expect(api.objectCreateBucket).not.toHaveBeenCalled();
  });
});

describe("while the objects are not known", () => {
  it("does not call the bucket empty while the buckets are loading", async () => {
    api.listObjectBuckets.mockReturnValue(new Promise(() => {}));
    show();
    expect(await screen.findByText("Loading objects…")).toBeInTheDocument();
    expect(screen.queryByText("No objects in this bucket.")).not.toBeInTheDocument();
  });

  it("does not say there are no buckets when they could not be listed", async () => {
    api.listObjectBuckets.mockRejectedValue(new Error("no responders"));
    show();
    expect(await screen.findByText(/no responders/)).toBeInTheDocument();
    expect(screen.queryByText("No Object-Store buckets")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading objects…")).not.toBeInTheDocument();
  });
});
