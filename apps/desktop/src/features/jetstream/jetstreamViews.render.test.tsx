import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode, JSX } from "react";
import { StreamDiscard, StreamRetention, StreamStorage, type ConsumerInfoDto, type StreamInfoDto } from "@bindings";

const api = vi.hoisted(() => ({
  listStreams: vi.fn(),
  listConsumers: vi.fn(),
  createStream: vi.fn(),
  updateStream: vi.fn(),
  updateConsumer: vi.fn(),
  fetchMessages: vi.fn(),
  deleteStream: vi.fn(),
  deleteConsumer: vi.fn(),
}));

vi.mock("@bindings", async (orig) => {
  const real = await orig<typeof import("@bindings")>();
  return { ...real, ipc: { ...real.ipc, jetstream: { ...real.ipc.jetstream, ...api } } };
});
/** The connection's access level, changed per test. */
const level = vi.hoisted(() => ({ authority: "READ_WRITE" }));
vi.mock("../../lib/activeConnection", () => ({
  useActiveConnection: () => ({ connections: [{ connectionId: "conn-1", authority: level.authority }] }),
}));
vi.mock("../../components/RequireConnection", () => ({
  RequireConnection: ({ children }: { children: (id: string) => ReactNode }) => <>{children("conn-1")}</>,
}));

import { useUiStore } from "../../lib/uiStore";
import { ProductionContext } from "../../lib/production";
import { InFront } from "../../lib/inFront";
import { ConfirmProvider } from "../../components/ConfirmDialog";
import { StreamsView } from "./StreamsView";
import { ConsumersView } from "./ConsumersView";
import { ConsumerLabView } from "./ConsumerLabView";
import { MessageBrowserView } from "./MessageBrowserView";

function stream(name: string, over: Partial<StreamInfoDto["state"]> = {}, subjects = [`${name.toLowerCase()}.>`]): StreamInfoDto {
  return {
    config: {
      name,
      subjects,
      retention: StreamRetention.Limits,
      storage: StreamStorage.File,
      discard: StreamDiscard.Old,
      numReplicas: 1,
      maxBytes: 1024 ** 3,
      maxAgeMs: 7 * 86_400_000,
    },
    state: { messages: 10, bytes: 2048, firstSeq: 1, lastSeq: 10, consumerCount: 1, numSubjects: 2, numDeleted: 0, ...over },
    createdRfc3339: "2026-12-01T00:00:00Z",
  };
}

function consumer(name: string, streamName: string, over: Partial<ConsumerInfoDto> = {}): ConsumerInfoDto {
  return {
    name,
    streamName,
    durableName: name,
    isPull: true,
    deliverPolicy: "all",
    ackPolicy: "explicit",
    numPending: 0,
    numAckPending: 0,
    numRedelivered: 0,
    numWaiting: 1,
    ackFloorStreamSeq: 10,
    deliveredStreamSeq: 10,
    ...over,
  };
}

function renderView(view: JSX.Element): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ConfirmProvider>{view}</ConfirmProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  level.authority = "READ_WRITE";
  window.innerWidth = 1400;
  useUiStore.setState({ view: "streams", jsTarget: null, tailSubject: null, tailQueueGroup: null });
  api.listStreams.mockResolvedValue({ streams: [stream("ORDERS", { messages: 1_204_511 }), stream("AUDIT", { messages: 9 })] });
  api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
    consumers:
      streamName === "ORDERS"
        ? [consumer("worker", "ORDERS", { numPending: 40, numWaiting: 0 }), consumer("billing", "ORDERS")]
        : [consumer("tap", "AUDIT", { isPull: false, deliverSubject: "audit.tap", numWaiting: 0 })],
  }));
});

describe("Streams view", () => {
  it("lists streams in a sortable table and shows the first one's details", async () => {
    renderView(<StreamsView />);
    const table = await screen.findByRole("table");
    const names = within(table).getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent);
    expect(names).toEqual(["AUDIT", "ORDERS"]);
    expect(screen.getByRole("heading", { name: "AUDIT" })).toBeInTheDocument();

    // Sort by messages: the header toggles to descending first for numbers.
    await userEvent.click(within(table).getByRole("button", { name: /Messages/ }));
    const sorted = within(table).getAllByRole("row").slice(1).map((r) => r.querySelector("td")!.textContent);
    expect(sorted).toEqual(["ORDERS", "AUDIT"]);
    expect(within(table).getByText("1.2M")).toBeInTheDocument();
  });

  it("shows API JSON and a CLI recipe for the selected stream", async () => {
    const user = userEvent.setup();
    renderView(<StreamsView />);
    await user.click(await screen.findByText("ORDERS"));
    await user.click(screen.getByRole("tab", { name: "JSON" }));
    expect(screen.getByText(/"max_age": 604800000000000/)).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "CLI" }));
    expect(screen.getByText(/nats stream add --config ORDERS\.json/)).toBeInTheDocument();
  });

  it("keeps the purge dialog open on a click in its padding, and closes it on the dimmed area", async () => {
    const user = userEvent.setup();
    renderView(<StreamsView />);
    await user.click(await screen.findByRole("button", { name: "Purge" }));
    const warning = screen.getByText(/Purged messages are gone for good/);
    const panel = warning.parentElement!.parentElement!;
    await user.click(panel);
    expect(warning).toBeInTheDocument();
    await user.click(panel.parentElement!);
    expect(screen.queryByText(/Purged messages are gone for good/)).not.toBeInTheDocument();
  });

  it("purges a production stream only after its name is typed", async () => {
    const user = userEvent.setup();
    renderView(
      <ProductionContext.Provider value>
        <StreamsView />
      </ProductionContext.Provider>,
    );
    await user.click(await screen.findByRole("button", { name: "Purge" }));
    const dialogPurge = () => screen.getAllByRole("button", { name: /^Purge/ }).at(-1)!;
    expect(dialogPurge()).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "Type AUDIT to continue" }), "AUDIT");
    expect(dialogPurge()).toBeEnabled();
  });

  it("saves an edit to a production stream only after its name is typed", async () => {
    api.updateStream.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderView(
      <ProductionContext.Provider value>
        <StreamsView />
      </ProductionContext.Provider>,
    );
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText(/^Max messages/), "5");
    await user.click(screen.getByRole("button", { name: "Save 1 change" }));
    expect(api.updateStream).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "Type AUDIT to continue" }), "AUDIT");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.updateStream).toHaveBeenCalledTimes(1));
  });

  it("links to the stream's messages and consumers", async () => {
    const user = userEvent.setup();
    renderView(<StreamsView />);
    await user.click(await screen.findByText("ORDERS"));
    await user.click(screen.getByRole("button", { name: "Browse messages" }));
    expect(useUiStore.getState()).toMatchObject({ view: "browser", jsTarget: { view: "browser", stream: "ORDERS" } });
  });

  it("opens creation in a drawer and validates human-friendly limits", async () => {
    const user = userEvent.setup();
    api.createStream.mockResolvedValue(stream("EVENTS"));
    renderView(<StreamsView />);
    await user.click(await screen.findByRole("button", { name: "New stream" }));
    const drawer = screen.getByRole("dialog", { name: "New stream" });
    const create = within(drawer).getByRole("button", { name: "Create stream" });
    // A new stream starts at its name.
    expect(within(drawer).getByPlaceholderText("ORDERS")).toHaveFocus();

    await user.type(within(drawer).getByPlaceholderText("ORDERS"), "ORDERS");
    expect(within(drawer).getByText("A stream with this name already exists.")).toBeInTheDocument();
    await user.clear(within(drawer).getByPlaceholderText("ORDERS"));
    await user.type(within(drawer).getByPlaceholderText("ORDERS"), "EVENTS");
    await user.type(within(drawer).getByPlaceholderText(/orders\.>/), "events.>");
    await user.type(within(drawer).getByPlaceholderText("7d"), "soon");
    expect(within(drawer).getByText("Not a valid duration.")).toBeInTheDocument();
    expect(create).toBeDisabled();

    await user.clear(within(drawer).getByPlaceholderText("7d"));
    await user.type(within(drawer).getByPlaceholderText("7d"), "1h30m");
    await user.type(within(drawer).getByPlaceholderText("10GiB"), "512MiB");
    await user.click(create);

    await waitFor(() => expect(api.createStream).toHaveBeenCalledOnce());
    expect(api.createStream.mock.calls[0]![0].config).toMatchObject({
      name: "EVENTS",
      subjects: ["events.>"],
      maxAgeMs: 5_400_000,
      maxBytes: 512 * 1024 ** 2,
    });
  });
});

describe("Editing a stream", () => {
  it("prefills exact values, locks what can't change and saves only real changes", async () => {
    const user = userEvent.setup();
    api.updateStream.mockImplementation(async ({ config }) => ({ ...stream("ORDERS"), config }));
    renderView(<StreamsView />);
    await user.click(await screen.findByText("ORDERS"));
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const drawer = screen.getByRole("dialog", { name: "Edit stream ORDERS" });

    expect(within(drawer).getByPlaceholderText("ORDERS")).toHaveValue("ORDERS");
    expect(within(drawer).getByPlaceholderText("ORDERS")).toHaveAttribute("readonly");
    expect(within(drawer).getByRole("button", { name: /^Storage/ })).toBeDisabled();
    expect(within(drawer).getByPlaceholderText("10GiB")).toHaveValue("1GiB");
    expect(within(drawer).getByPlaceholderText("7d")).toHaveValue("7d");
    expect(within(drawer).getByRole("button", { name: "No changes" })).toBeDisabled();

    await user.type(within(drawer).getByPlaceholderText("1_000_000"), "1000");
    expect(within(drawer).getByText(/the oldest 1,203,511 will be deleted/)).toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "Save 1 change" }));

    await waitFor(() => expect(api.updateStream).toHaveBeenCalledOnce());
    expect(api.createStream).not.toHaveBeenCalled();
    expect(api.updateStream.mock.calls[0]![0].config).toMatchObject({
      name: "ORDERS",
      maxMessages: 1000,
      maxBytes: 1024 ** 3,
      maxAgeMs: 7 * 86_400_000,
    });
  });
});

describe("Editing a consumer", () => {
  it("locks policies, prefills limits and sends the unchanged immutables back", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers:
        streamName === "ORDERS"
          ? [consumer("worker", "ORDERS", { maxDeliver: 3, ackWaitSeconds: 30, maxAckPending: 1000, deliverPolicy: "byStartSequence", optStartSeq: 42 })]
          : [],
    }));
    api.updateConsumer.mockImplementation(async ({ config }) => consumer(config.durableName, "ORDERS"));
    renderView(<ConsumersView />);
    await screen.findByRole("table");
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    const drawer = screen.getByRole("dialog", { name: "Edit consumer worker" });

    expect(within(drawer).getByPlaceholderText("worker")).toHaveAttribute("readonly");
    expect(within(drawer).getByRole("button", { name: /^Ack policy/ })).toBeDisabled();
    expect(within(drawer).getByPlaceholderText("233")).toHaveValue("42");
    expect(within(drawer).getByPlaceholderText("5")).toHaveValue("3");
    expect(within(drawer).getByPlaceholderText("30s")).toHaveValue("30s");

    await user.clear(within(drawer).getByPlaceholderText("5"));
    await user.type(within(drawer).getByPlaceholderText("5"), "10");
    await user.type(within(drawer).getByPlaceholderText("orders.eu.>"), "orders.eu.>");
    await user.click(within(drawer).getByRole("button", { name: "Save 2 changes" }));

    await waitFor(() => expect(api.updateConsumer).toHaveBeenCalledOnce());
    expect(api.updateConsumer.mock.calls[0]![0]).toMatchObject({
      streamName: "ORDERS",
      config: {
        durableName: "worker",
        ackPolicy: "explicit",
        deliverPolicy: "byStartSequence",
        optStartSeq: 42,
        maxDeliver: 10,
        ackWaitSeconds: 30,
        maxAckPending: 1000,
        filterSubject: "orders.eu.>",
      },
    });
  });
});

describe("Consumers view", () => {
  it("puts consumers needing attention first and explains why", async () => {
    useUiStore.setState({ view: "consumers" });
    renderView(<ConsumersView />);
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(4));
    const first = within(table).getAllByRole("row")[1]!;
    expect(first).toHaveTextContent("worker");
    expect(screen.getByText(/no client is pulling/)).toBeInTheDocument();
  });

  it("filters to issues only", async () => {
    const user = userEvent.setup();
    renderView(<ConsumersView />);
    await screen.findByRole("table");
    await waitFor(() => expect(screen.getByRole("button", { name: /Needs attention \(1\)/ })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Needs attention/ }));
    expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(2);
  });

  it("opens a pull consumer in Consumer Lab, and a push consumer in Live Tail", async () => {
    const user = userEvent.setup();
    renderView(<ConsumersView />);
    await screen.findByRole("table");
    await waitFor(() => expect(screen.getAllByText("worker").length).toBeGreaterThan(0));
    await user.click(screen.getByRole("button", { name: "Open in Consumer Lab" }));
    expect(useUiStore.getState().jsTarget).toEqual({ view: "consumerlab", stream: "ORDERS", consumer: "worker" });

    await user.click(within(screen.getByRole("table")).getByText("tap"));
    await user.click(screen.getByRole("button", { name: "Watch in Live Tail" }));
    expect(useUiStore.getState()).toMatchObject({ view: "livetail", tailSubject: "audit.tap" });
  });

  it("honours a link from the Streams view by filtering to that stream", async () => {
    useUiStore.setState({ jsTarget: { view: "consumers", stream: "AUDIT" } });
    renderView(<ConsumersView />);
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    expect(within(table).getByText("tap")).toBeInTheDocument();
    expect(useUiStore.getState().jsTarget).toBeNull();
  });
});

describe("Consumer Lab", () => {
  it("explains a fetch that returns nothing because max ack pending is full", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers:
        streamName === "ORDERS"
          ? [consumer("puller", "AUDIT", { numPending: 15, numAckPending: 5, maxAckPending: 5, ackWaitSeconds: 30 })]
          : [],
    }));
    api.fetchMessages.mockResolvedValue({ messages: [] });
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    expect(await screen.findByText(/Delivery paused: 5 of 5 allowed messages are waiting for an ack/)).toBeInTheDocument();
    expect(screen.getByText(/15 more are queued/)).toBeInTheDocument();
  });

  it("asks for the name before acking on a production work queue", async () => {
    const user = userEvent.setup();
    const audit = stream("AUDIT");
    api.listStreams.mockResolvedValue({ streams: [{ ...audit, config: { ...audit.config, retention: StreamRetention.WorkQueue } }] });
    api.listConsumers.mockResolvedValue({ consumers: [consumer("puller", "AUDIT", { numPending: 1 })] });
    api.fetchMessages.mockResolvedValue({
      messages: [{ streamSeq: 1, numDelivered: 1, subject: "audit.x", payloadBase64: btoa("hi"), size: 2, ackSubject: "$JS.ACK.1", headers: [] }],
    });
    const publish = vi.spyOn((await import("@bindings")).ipc.pubsub, "publish").mockResolvedValue(undefined as never);
    publish.mockClear();
    renderView(
      <ProductionContext.Provider value>
        <ConsumerLabView />
      </ProductionContext.Provider>,
    );
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    await user.click(await screen.findByRole("button", { name: "Ack all (1)" }));
    expect(publish).not.toHaveBeenCalled();
    await user.type(screen.getByRole("textbox", { name: "Type AUDIT to continue" }), "AUDIT");
    await user.click(screen.getByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  });

  it("acks every fetched message at once", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 2 })] : [],
    }));
    const msg = (seq: number) => ({ streamSeq: seq, numDelivered: 1, subject: "audit.x", payloadBase64: btoa("hi"), size: 2, ackSubject: `$JS.ACK.${seq}`, headers: [] });
    api.fetchMessages.mockResolvedValue({ messages: [msg(1), msg(2)] });
    const publish = vi.spyOn((await import("@bindings")).ipc.pubsub, "publish").mockResolvedValue(undefined as never);
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    await user.click(await screen.findByRole("button", { name: "Ack all (2)" }));
    await waitFor(() => expect(within(screen.getByRole("listbox", { name: "Fetched messages" })).getAllByText("Acked")).toHaveLength(2));
    expect(publish.mock.calls.map((c) => c[0].subject)).toEqual(["$JS.ACK.1", "$JS.ACK.2"]);
  });

  it("shows what an ack settles under ack policy all", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 3, ackPolicy: "all" })] : [],
    }));
    const msg = (seq: number) => ({ streamSeq: seq, numDelivered: 1, subject: `audit.m${seq}`, payloadBase64: btoa("x"), size: 1, ackSubject: `$JS.ACK.${seq}`, headers: [] });
    api.fetchMessages.mockResolvedValue({ messages: [msg(1), msg(2), msg(3)] });
    vi.spyOn((await import("@bindings")).ipc.pubsub, "publish").mockResolvedValue(undefined as never);
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    const list = await screen.findByRole("listbox", { name: "Fetched messages" });
    await user.click(within(list).getAllByRole("option")[2]!);
    await user.click(screen.getByRole("button", { name: "Ack" }));
    await waitFor(() => expect(within(list).getAllByText("Acked")).toHaveLength(3));
    expect(screen.queryByRole("button", { name: /Ack all/ })).not.toBeInTheDocument();
  });

  it.each([
    [StreamRetention.Limits, /Other consumers of the stream are not affected/],
    [StreamRetention.WorkQueue, /the message is deleted from it/],
  ])("says what Term does on a %s stream", async (retention, consequence) => {
    const user = userEvent.setup();
    const orders = stream("ORDERS");
    api.listStreams.mockResolvedValue({ streams: [{ ...orders, config: { ...orders.config, retention } }] });
    api.listConsumers.mockResolvedValue({ consumers: [consumer("puller", "ORDERS", { numPending: 1 })] });
    api.fetchMessages.mockResolvedValue({
      messages: [{ streamSeq: 1, numDelivered: 1, subject: "orders.a", payloadBase64: btoa("x"), size: 1, ackSubject: "$JS.ACK.1", headers: [] }],
    });
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    await user.click(await screen.findByRole("button", { name: "Term" }));
    expect(await screen.findByText(consequence)).toBeInTheDocument();
    expect(screen.queryByText(/or any other consumer/)).not.toBeInTheDocument();
  });

  it("shows the selected message beside a compact list, and moves on after a decision", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 3 })] : [],
    }));
    const msg = (seq: number) => ({ streamSeq: seq, numDelivered: 1, subject: `audit.m${seq}`, payloadBase64: btoa(`payload-${seq}`), size: 9, ackSubject: `$JS.ACK.${seq}`, headers: [] });
    api.fetchMessages.mockResolvedValue({ messages: [msg(1), msg(2), msg(3)] });
    const publish = vi.spyOn((await import("@bindings")).ipc.pubsub, "publish").mockResolvedValue(undefined as never);
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    const list = await screen.findByRole("listbox", { name: "Fetched messages" });
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    // Picking a row shows it in the detail pane.
    await user.click(options[1]!);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("payload-2", { selector: "pre, pre *" })).toBeInTheDocument();

    // Acking it moves the selection to the next undecided message.
    await user.click(screen.getByRole("button", { name: "Ack" }));
    await waitFor(() => expect(options[2]).toHaveAttribute("aria-selected", "true"));
    expect(publish.mock.calls.map((c) => [c[0].subject, c[0].payload])).toEqual([["$JS.ACK.2", "+ACK"]]);

    // Keyboard: up twice to message 1, then N naks it.
    list.focus();
    await user.keyboard("{ArrowUp}{ArrowUp}n");
    await waitFor(() => expect(publish).toHaveBeenCalledWith(expect.objectContaining({ subject: "$JS.ACK.1", payload: "-NAK" })));
  });

  it.each([
    ["asks for no acks", { ackPolicy: "none" }, /counts as done and isn't sent again/],
    ["delivers only once", { maxDeliver: 1 }, /One delivery each/],
  ])("says a fetch takes the messages when the consumer %s", async (_, over, note) => {
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 3, ...over })] : [],
    }));
    renderView(<ConsumerLabView />);
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.getByText(/its workers don't get what you fetch/)).toBeInTheDocument();
    expect(screen.queryByText(/come back after the ack wait/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fetch" })).toBeEnabled();
  });

  it("won't offer a nak on a message's last delivery", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 1, maxDeliver: 2 })] : [],
    }));
    api.fetchMessages.mockResolvedValue({
      messages: [{ streamSeq: 1, numDelivered: 2, subject: "audit.a", payloadBase64: btoa("x"), size: 1, ackSubject: "$JS.ACK.1", headers: [] }],
    });
    const publish = vi.spyOn((await import("@bindings")).ipc.pubsub, "publish").mockResolvedValue(undefined as never);
    publish.mockClear();
    renderView(<ConsumerLabView />);
    await user.click(await screen.findByRole("button", { name: "Fetch" }));
    expect(await screen.findByRole("button", { name: "Nak" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ack" })).toBeEnabled();
    screen.getByRole("listbox", { name: "Fetched messages" }).focus();
    await user.keyboard("n");
    expect(publish).not.toHaveBeenCalled();
  });

  it("opens a push consumer with a queue group in Live Tail with that group", async () => {
    const user = userEvent.setup();
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers:
        streamName === "ORDERS"
          ? [consumer("tap", "AUDIT", { isPull: false, deliverSubject: "audit.tap", deliverGroup: "workers" })]
          : [],
    }));
    renderView(<ConsumerLabView />);
    expect(await screen.findByText(/delivers only to the queue group/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Watch “audit.tap” in Live Tail/ }));
    expect(useUiStore.getState()).toMatchObject({ view: "livetail", tailSubject: "audit.tap", tailQueueGroup: "workers" });
  });
});

describe("Access level (ADR-0020)", () => {
  it("turns off creating, editing, purging and deleting streams on a read-only connection", async () => {
    level.authority = "READ";
    renderView(<StreamsView />);
    await screen.findByRole("heading", { name: "AUDIT" });
    for (const name of ["New stream", "Edit", "Purge", "Delete"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toBeDisabled();
      expect(button.title).toMatch(/read-only/);
    }
    expect(screen.getByRole("button", { name: "Browse messages" })).toBeEnabled();
  });

  it("keeps streams listed and editable on a write-only connection", async () => {
    level.authority = "WRITE";
    renderView(<StreamsView />);
    await screen.findByRole("heading", { name: "AUDIT" });
    expect(screen.getByRole("button", { name: "Purge" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "New stream" })).toBeEnabled();
  });

  it("keeps a read-only connection from fetching what won't be delivered again", async () => {
    level.authority = "READ";
    api.listConsumers.mockImplementation(async ({ streamName }: { streamName: string }) => ({
      consumers: streamName === "ORDERS" ? [consumer("puller", "AUDIT", { numPending: 3, ackPolicy: "none" })] : [],
    }));
    renderView(<ConsumerLabView />);
    const fetch = await screen.findByRole("button", { name: "Fetch" });
    expect(fetch).toBeDisabled();
    expect(fetch.title).toMatch(/read-only.*take it for good/);
    expect(screen.getByText(/so Fetch is off/)).toBeInTheDocument();
  });

  it("lets a read-only connection fetch in Consumer Lab but not ack", async () => {
    level.authority = "READ";
    api.fetchMessages.mockResolvedValue({
      messages: [{ subject: "orders.new", streamSeq: 1, consumerSeq: 1, numDelivered: 1, payloadBase64: "aGk=", size: 2, headers: [], ackSubject: "$JS.ACK.1" }],
    });
    const user = userEvent.setup();
    renderView(<ConsumerLabView />);
    const fetch = await screen.findByRole("button", { name: "Fetch" });
    await waitFor(() => expect(fetch).toBeEnabled());
    await user.click(fetch);
    for (const name of ["Ack", "Nak", "Term", /Ack all/]) {
      expect(await screen.findByRole("button", { name })).toBeDisabled();
    }
  });
});

describe("A page in the background", () => {
  it("asks the server nothing until it's on screen again", async () => {
    api.listStreams.mockResolvedValue({ streams: [stream("ORDERS")] });
    api.listConsumers.mockResolvedValue({ consumers: [] });
    const qc = new QueryClient();
    const page = (inFront: boolean) => (
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <InFront.Provider value={inFront}>
            <ConsumersView />
          </InFront.Provider>
        </ConfirmProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(page(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(api.listStreams).not.toHaveBeenCalled();
    rerender(page(true));
    await waitFor(() => expect(api.listConsumers).toHaveBeenCalled());
  });
});

describe("while the streams are not known", () => {
  const CLAIMS = /No streams|No consumers|No messages|Nothing after|Needs attention \(0\)/;
  const PAGES: [string, JSX.Element][] = [
    ["Streams", <StreamsView />],
    ["Consumers", <ConsumersView />],
    ["Message Browser", <MessageBrowserView />],
    ["Consumer Lab", <ConsumerLabView />],
  ];

  it.each(PAGES)("%s says it is loading, not that anything is missing", async (_name, view) => {
    api.listStreams.mockReturnValue(new Promise(() => {}));
    renderView(view);
    expect((await screen.findAllByText(/^Loading/)).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(CLAIMS);
  });

  it.each(PAGES)("%s shows the error, and claims nothing, when they cannot be listed", async (_name, view) => {
    api.listStreams.mockRejectedValue(new Error("no responders"));
    renderView(view);
    expect(await screen.findByText(/no responders/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(CLAIMS);
    expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
  });

  it("Consumers keeps loading until each stream's consumers have been listed", async () => {
    api.listConsumers.mockReturnValue(new Promise(() => {}));
    renderView(<ConsumersView />);
    expect(await screen.findByText("Loading consumers…")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(CLAIMS);
  });
});
