import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { KvOperation, type KvWatchEvent } from "@bindings";

const api = vi.hoisted(() => ({
  listBuckets: vi.fn(),
  listKeys: vi.fn(),
  kvGet: vi.fn(),
  kvPut: vi.fn(),
  kvHistory: vi.fn(),
  kvWatch: vi.fn(),
  kvDeleteBucket: vi.fn(),
}));
const unsubscribe = vi.hoisted(() => vi.fn());

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return {
    ...real,
    ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...api }, pubsub: { ...real.ipc.pubsub, unsubscribe } },
  };
});
const level = vi.hoisted(() => ({ authority: "READ_WRITE" }));
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: level.authority }] }),
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { ConfirmProvider } from "../../components/ConfirmDialog";
import { KvView } from "./KvView";

const entry = (value: string, revision: number) => ({
  entry: { key: "timeout", valueBase64: btoa(value), revision, isDeleted: false },
});
const revision = (value: string, rev: number, operation = KvOperation.Put) => ({
  key: "timeout",
  valueBase64: btoa(value),
  revision: rev,
  operation,
  created: "2026-12-01T00:00:00Z",
});

function show(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>
        <KvView />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

/** Start the view, open the key and hand back the watch's event callback. */
async function openKey(user: ReturnType<typeof userEvent.setup>): Promise<HTMLTextAreaElement> {
  show();
  await user.click(await screen.findByRole("button", { name: "timeout" }));
  const editor = (await screen.findByPlaceholderText("(empty)")) as HTMLTextAreaElement;
  await waitFor(() => expect(editor.value).toBe("30"));
  return editor;
}

let emit: (event: KvWatchEvent) => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  level.authority = "READ_WRITE";
  window.innerWidth = 1400;
  api.listBuckets.mockResolvedValue({ buckets: [{ bucket: "config", values: 1, history: 5, ttlSeconds: 0, bytes: 10 }] });
  api.listKeys.mockResolvedValue({ keys: ["timeout"] });
  api.kvGet.mockResolvedValue(entry("30", 2));
  api.kvHistory.mockResolvedValue({ revisions: [revision("30", 2), revision("10", 1)] });
  api.kvWatch.mockImplementation(async (_req: unknown, onEvent: (event: KvWatchEvent) => void) => {
    emit = onEvent;
    return { subscriptionId: "watch-1" };
  });
});

describe("Key-Value history", () => {
  it("lists revisions and restores an old value after asking", async () => {
    const user = userEvent.setup();
    api.kvPut.mockResolvedValue({ revision: 3 });
    await openKey(user);
    await user.click(screen.getByRole("button", { name: "History" }));

    expect(await screen.findByText("This bucket keeps the last 5 revisions of each key.")).toBeInTheDocument();
    // The latest value is what's there now: only older ones can be restored.
    expect(screen.queryByRole("button", { name: "Restore revision 2" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Restore revision 1" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Restore value" }));

    await waitFor(() =>
      expect(api.kvPut).toHaveBeenCalledWith({
        connectionId: "conn-1",
        bucket: "config",
        key: "timeout",
        valueBase64: btoa("10"),
      }),
    );
  });
});

describe("Key-Value watch", () => {
  it("shows changes and refreshes the open key, then stops when turned off", async () => {
    const user = userEvent.setup();
    const editor = await openKey(user);
    await user.click(screen.getByRole("button", { name: "Watch" }));
    expect(await screen.findByText("watching")).toBeInTheDocument();

    api.kvGet.mockResolvedValue(entry("45", 3));
    act(() => emit({ kind: "change", data: revision("45", 3) }));
    await waitFor(() => expect(editor.value).toBe("45"));
    expect(screen.getByText("rev 3", { selector: "span.font-mono" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Stop watching" }));
    expect(unsubscribe).toHaveBeenCalledWith("watch-1");
  });

  it("refetches again for a change that lands while a refresh is running", async () => {
    const user = userEvent.setup();
    await openKey(user);
    await user.click(screen.getByRole("button", { name: "Watch" }));
    await screen.findByText("watching");

    // Hold the first refresh open, so the second change arrives during it.
    let finish: () => void = () => {};
    api.listKeys.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ keys: ["timeout"] }))));
    const calls = api.listKeys.mock.calls.length;
    act(() => emit({ kind: "change", data: revision("45", 3) }));
    await waitFor(() => expect(api.listKeys).toHaveBeenCalledTimes(calls + 1));
    api.listKeys.mockResolvedValue({ keys: ["timeout", "retries"] });
    act(() => emit({ kind: "change", data: { ...revision("3", 4), key: "retries" } }));
    await act(async () => finish());

    expect(await screen.findByRole("button", { name: "retries" })).toBeInTheDocument();
  });

  it("says how many changes it left out, and reads the open key again", async () => {
    const user = userEvent.setup();
    const editor = await openKey(user);
    await user.click(screen.getByRole("button", { name: "Watch" }));
    await screen.findByText("watching");

    api.kvGet.mockResolvedValue(entry("77", 9));
    act(() => emit({ kind: "skipped", data: 1200 }));
    expect(screen.getByText("1,200 not shown")).toBeInTheDocument();
    await waitFor(() => expect(editor.value).toBe("77"));
  });

  it("keeps an unsaved edit when the key changes underneath it", async () => {
    const user = userEvent.setup();
    const editor = await openKey(user);
    await user.click(screen.getByRole("button", { name: "Watch" }));
    await screen.findByText("watching");
    await user.clear(editor);
    await user.type(editor, "99");

    api.kvGet.mockResolvedValue(entry("45", 3));
    act(() => emit({ kind: "change", data: revision("45", 3) }));
    expect(await screen.findByText("This key changed (now rev 3).")).toBeInTheDocument();
    expect(editor.value).toBe("99");

    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(editor.value).toBe("45"));
    expect(screen.queryByText("This key changed (now rev 3).")).not.toBeInTheDocument();
  });
});

describe("a bucket deleted elsewhere", () => {
  it("says so and moves on to one that exists", async () => {
    const user = userEvent.setup();
    const bucket = (name: string) => ({ bucket: name, values: 1, history: 5, ttlSeconds: 0, bytes: 10 });
    api.listBuckets.mockResolvedValue({ buckets: [bucket("config"), bucket("other")] });
    await openKey(user);

    api.listBuckets.mockResolvedValue({ buckets: [bucket("other")] });
    await new Promise((r) => setTimeout(r, 5));
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Bucket “config” no longer exists.");
    expect(screen.getByText(/Key-Value — other/)).toBeInTheDocument();
  });
});

describe("deleting a bucket", () => {
  it("asks first", async () => {
    const user = userEvent.setup();
    api.kvDeleteBucket.mockResolvedValue(undefined);
    show();
    await screen.findByRole("button", { name: "timeout" });
    await user.click(screen.getByRole("button", { name: "Delete bucket" }));
    expect(api.kvDeleteBucket).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete bucket" }));
    await waitFor(() => expect(api.kvDeleteBucket).toHaveBeenCalledWith({ connectionId: "conn-1", bucket: "config" }));
  });

  it("is off for a read-only connection", async () => {
    level.authority = "READ";
    show();
    await screen.findByRole("button", { name: "timeout" });
    expect(screen.getByRole("button", { name: "Delete bucket" })).toBeDisabled();
  });
});
