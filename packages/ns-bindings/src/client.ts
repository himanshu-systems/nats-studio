import { invoke, Channel } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppEvent,
  AppInfo,
  ConnectionProfile,
  ConnectionProfileInput,
  ConnectionStatusDto,
  ConnectionSummary,
  ConnzDto,
  ConnzRequest,
  ConsumerInfoDto,
  CreateConsumerRequest,
  CreateStreamRequest,
  DeleteBucketRequest,
  DeleteConsumerRequest,
  DeleteMessageRequest,
  DeleteObjectRequest,
  DeleteStreamRequest,
  FetchMessagesRequest,
  FetchMessagesResponse,
  GetMessagesRequest,
  GetMessagesResponse,
  GetObjectRequest,
  GetObjectResponse,
  GetStreamRequest,
  HealthStatus,
  IpcError,
  JsAccountInfoDto,
  JsAccountInfoRequest,
  KvCreateBucketRequest,
  KvDeleteRequest,
  KvGetRequest,
  KvHistoryRequest,
  KvHistoryResponse,
  KvWatchEvent,
  KvWatchRequest,
  PauseConsumerRequest,
  ResumeConsumerRequest,
  KvGetResponse,
  KvPutRequest,
  KvPutResponse,
  ListBucketsRequest,
  ListBucketsResponse,
  ListConnectionsResponse,
  ListConsumersRequest,
  ListConsumersResponse,
  ListKeysRequest,
  ListKeysResponse,
  ListObjectBucketsRequest,
  ListObjectBucketsResponse,
  ListObjectsRequest,
  ListObjectsResponse,
  ListProfilesResponse,
  ListSavedRequestsResponse,
  ListStreamsRequest,
  ListStreamsResponse,
  MessageView,
  MonitorRequest,
  ObjectCreateBucketRequest,
  ObjectInfoDto,
  ObjectProgress,
  ObjectPutRequest,
  ObjectStreamRequest,
  PublishRequest,
  PurgeStreamRequest,
  PurgeStreamResponse,
  RequestRequest,
  SavedRequestDto,
  SavedRequestInput,
  SessionIdentityDto,
  Settings,
  StreamInfoDto,
  StreamSubjectsRequest,
  StreamSubjectsResponse,
  SubscribeRequest,
  SubscriptionHandle,
  SubStreamEvent,
  UpdateConsumerRequest,
  UpdateStreamRequest,
  VarzDto,
} from "./generated/types";

/**
 * Frontend rehydration of the backend's `IpcError` wire DTO. TanStack Query and
 * UI code branch on `code`/`retriable`. See spine section 7.5.
 */
export class NatsStudioError extends Error {
  readonly code: IpcError["code"];
  readonly retriable: boolean;
  readonly correlationId?: string;
  readonly causes: string[];

  constructor(err: IpcError) {
    super(err.message);
    this.name = "NatsStudioError";
    this.code = err.code;
    this.retriable = err.retriable;
    this.correlationId = err.correlationId;
    this.causes = err.causes;
  }
}

function isIpcError(value: unknown): value is IpcError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    "retriable" in value
  );
}

/** Confirm this much at once at most, so the backend rarely has to wait. */
const ACK_MESSAGES = 200;
const ACK_BYTES = 1024 * 1024;
const ACK_DELAY_MS = 100;

/**
 * Tells the backend what has arrived on a subscription. It stops sending while
 * too much is unconfirmed, so a window that falls behind is skipped past
 * instead of piling messages up in memory.
 */
function acknowledger(): { received: (bytes: number) => void; start: (subscriptionId: string) => void } {
  let subscriptionId: string | null = null;
  let messages = 0;
  let bytes = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    // Before the subscription's id is known, keep counting.
    if (subscriptionId === null || messages === 0) return;
    void invoke("pubsub_ack", { req: { subscriptionId, messages, bytes } }).catch(() => undefined);
    messages = 0;
    bytes = 0;
  };
  return {
    received(size) {
      messages += 1;
      bytes += size;
      if (messages >= ACK_MESSAGES || bytes >= ACK_BYTES) flush();
      else timer ??= setTimeout(flush, ACK_DELAY_MS);
    },
    start(id) {
      subscriptionId = id;
      flush();
    },
  };
}

/** Opens a stream of events, confirming each as it arrives. */
function openStream<E>(
  command: string,
  req: unknown,
  onEvent: (event: E) => void,
  /** The size the backend counted for an event, or `null` if it counts none. */
  size: (event: E) => number | null,
): Promise<SubscriptionHandle> {
  const channel = new Channel<E>();
  const ack = acknowledger();
  channel.onmessage = (event) => {
    const bytes = size(event);
    if (bytes !== null) ack.received(bytes);
    onEvent(event);
  };
  return invoke<SubscriptionHandle>(command, { req, onEvent: channel }).then(
    (handle) => {
      ack.start(handle.subscriptionId);
      return handle;
    },
    (raw: unknown) => {
      if (isIpcError(raw)) throw new NatsStudioError(raw);
      throw raw;
    },
  );
}

/**
 * The single choke point for every Tauri command. Commands take one argument
 * named `req` and reject with an `IpcError`, which we normalize to a typed
 * `NatsStudioError`. Feature code must call through the `ipc` facade below,
 * never `invoke` with a string literal.
 */
export async function call<T>(command: string, req?: unknown): Promise<T> {
  try {
    return await invoke<T>(command, req === undefined ? undefined : { req });
  } catch (raw) {
    if (isIpcError(raw)) {
      throw new NatsStudioError(raw);
    }
    throw raw;
  }
}

/** Typed command facade, namespaced by subsystem. */
export const ipc = {
  app: {
    info: () => call<AppInfo>("app_info"),
    health: () => call<HealthStatus>("app_health"),
  },
  ui: {
    /** Interface size as a percentage (100 = normal). */
    setScale: (percent: number) => call<void>("ui_set_scale", percent),
  },
  settings: {
    get: () => call<Settings>("settings_get"),
    update: (settings: Settings) => call<void>("settings_update", { settings }),
  },
  connection: {
    listProfiles: () => call<ListProfilesResponse>("connection_list_profiles"),
    createProfile: (profile: ConnectionProfileInput) =>
      call<ConnectionProfile>("connection_create_profile", { profile }),
    updateProfile: (profile: ConnectionProfile) =>
      call<ConnectionProfile>("connection_update_profile", { profile }),
    deleteProfile: (id: string) => call<void>("connection_delete_profile", { id }),
    connect: (profileId: string) => call<ConnectionSummary>("connection_connect", { profileId }),
    disconnect: (connectionId: string) => call<void>("connection_disconnect", { connectionId }),
    list: () => call<ListConnectionsResponse>("connection_list"),
    getStatus: (connectionId: string) =>
      call<ConnectionStatusDto | null>("connection_get_status", { connectionId }),
    ping: (connectionId: string) => call<number>("connection_ping", { connectionId }),
    /** Who the server says this connection is, and what its permissions allow. */
    identity: (connectionId: string) =>
      call<SessionIdentityDto>("connection_identity", { connectionId }),
  },
  savedRequests: {
    list: () => call<ListSavedRequestsResponse>("saved_requests_list"),
    create: (savedRequest: SavedRequestInput) =>
      call<SavedRequestDto>("saved_requests_create", { savedRequest }),
    update: (savedRequest: SavedRequestDto) =>
      call<SavedRequestDto>("saved_requests_update", { savedRequest }),
    delete: (id: string) => call<void>("saved_requests_delete", { id }),
  },
  pubsub: {
    publish: (req: PublishRequest) => call<void>("pubsub_publish", req),
    request: (req: RequestRequest) => call<MessageView>("pubsub_request", req),
    /**
     * Open a streaming subscription. Each decoded message (and a terminal
     * `error`/`ended`) arrives on `onEvent` via a Tauri Channel. Resolves with a
     * `SubscriptionHandle` — pass its id to `unsubscribe` to stop the stream.
     */
    subscribe: (
      req: SubscribeRequest,
      onEvent: (event: SubStreamEvent) => void,
    ): Promise<SubscriptionHandle> =>
      openStream<SubStreamEvent>("pubsub_subscribe", req, onEvent, (event) =>
        event.kind === "message" ? event.data.size : null,
      ),
    unsubscribe: (subscriptionId: string) =>
      call<void>("pubsub_unsubscribe", { subscriptionId }),
  },
  jetstream: {
    listStreams: (req: ListStreamsRequest) =>
      call<ListStreamsResponse>("js_list_streams", req),
    getStream: (req: GetStreamRequest) => call<StreamInfoDto>("js_get_stream", req),
    createStream: (req: CreateStreamRequest) => call<StreamInfoDto>("js_create_stream", req),
    updateStream: (req: UpdateStreamRequest) => call<StreamInfoDto>("js_update_stream", req),
    streamSubjects: (req: StreamSubjectsRequest) =>
      call<StreamSubjectsResponse>("js_stream_subjects", req),
    deleteStream: (req: DeleteStreamRequest) => call<void>("js_delete_stream", req),
    purgeStream: (req: PurgeStreamRequest) =>
      call<PurgeStreamResponse>("js_purge_stream", req),
    listConsumers: (req: ListConsumersRequest) =>
      call<ListConsumersResponse>("js_list_consumers", req),
    createConsumer: (req: CreateConsumerRequest) =>
      call<ConsumerInfoDto>("js_create_consumer", req),
    updateConsumer: (req: UpdateConsumerRequest) =>
      call<ConsumerInfoDto>("js_update_consumer", req),
    deleteConsumer: (req: DeleteConsumerRequest) => call<void>("js_delete_consumer", req),
    pauseConsumer: (req: PauseConsumerRequest) =>
      call<ConsumerInfoDto>("js_pause_consumer", req),
    resumeConsumer: (req: ResumeConsumerRequest) =>
      call<ConsumerInfoDto>("js_resume_consumer", req),
    fetchMessages: (req: FetchMessagesRequest) =>
      call<FetchMessagesResponse>("js_fetch_messages", req),
    listBuckets: (req: ListBucketsRequest) =>
      call<ListBucketsResponse>("js_list_buckets", req),
    listKeys: (req: ListKeysRequest) => call<ListKeysResponse>("js_kv_keys", req),
    kvGet: (req: KvGetRequest) => call<KvGetResponse>("js_kv_get", req),
    kvPut: (req: KvPutRequest) => call<KvPutResponse>("js_kv_put", req),
    kvDelete: (req: KvDeleteRequest) => call<void>("js_kv_delete", req),
    kvCreateBucket: (req: KvCreateBucketRequest) => call<void>("js_kv_create_bucket", req),
    kvHistory: (req: KvHistoryRequest) => call<KvHistoryResponse>("js_kv_history", req),
    kvDeleteBucket: (req: DeleteBucketRequest) => call<void>("js_kv_delete_bucket", req),
    /**
     * Watch every key of a bucket. Changes made from now on arrive on `onEvent`
     * via a Tauri Channel, carrying only the start of a large value; stop with
     * `pubsub.unsubscribe`.
     */
    kvWatch: (
      req: KvWatchRequest,
      onEvent: (event: KvWatchEvent) => void,
    ): Promise<SubscriptionHandle> =>
      openStream<KvWatchEvent>("js_kv_watch", req, onEvent, (event) =>
        event.kind === "change" ? event.data.valueBase64.length : null,
      ),
    getMessages: (req: GetMessagesRequest) =>
      call<GetMessagesResponse>("js_get_messages", req),
    deleteMessage: (req: DeleteMessageRequest) => call<void>("js_delete_message", req),
    accountInfo: (req: JsAccountInfoRequest) => call<JsAccountInfoDto>("js_account_info", req),
    listObjectBuckets: (req: ListObjectBucketsRequest) =>
      call<ListObjectBucketsResponse>("js_list_object_buckets", req),
    listObjects: (req: ListObjectsRequest) =>
      call<ListObjectsResponse>("js_list_objects", req),
    getObject: (req: GetObjectRequest) => call<GetObjectResponse>("js_get_object", req),
    deleteObject: (req: DeleteObjectRequest) => call<void>("js_delete_object", req),
    objectCreateBucket: (req: ObjectCreateBucketRequest) =>
      call<void>("js_object_create_bucket", req),
    objectDeleteBucket: (req: DeleteBucketRequest) =>
      call<void>("js_object_delete_bucket", req),
    objectPut: (req: ObjectPutRequest) => call<ObjectInfoDto>("js_object_put", req),
    /**
     * Stream a local file into an object (no in-memory base64, no size cap).
     * Progress ticks arrive on `onProgress` via a Tauri Channel; resolves with
     * the stored object info.
     */
    objectPutFile: (
      req: ObjectStreamRequest,
      onProgress: (p: ObjectProgress) => void,
    ): Promise<ObjectInfoDto> => {
      const channel = new Channel<ObjectProgress>();
      channel.onmessage = onProgress;
      return invoke<ObjectInfoDto>("js_object_put_file", { req, onProgress: channel }).catch(
        (raw: unknown) => {
          if (isIpcError(raw)) throw new NatsStudioError(raw);
          throw raw;
        },
      );
    },
    /**
     * Stream an object to a local file (uncapped). Progress ticks arrive on
     * `onProgress` via a Tauri Channel.
     */
    objectGetFile: (
      req: ObjectStreamRequest,
      onProgress: (p: ObjectProgress) => void,
    ): Promise<void> => {
      const channel = new Channel<ObjectProgress>();
      channel.onmessage = onProgress;
      return invoke<void>("js_object_get_file", { req, onProgress: channel }).catch(
        (raw: unknown) => {
          if (isIpcError(raw)) throw new NatsStudioError(raw);
          throw raw;
        },
      );
    },
  },
  monitor: {
    varz: (req: MonitorRequest) => call<VarzDto>("monitor_varz", req),
    connz: (req: ConnzRequest) => call<ConnzDto>("monitor_connz", req),
  },
};

/**
 * Subscribe to the single ambient event channel bridged from the Rust event bus
 * (`ns://event`). Returns an unlisten function. Each `AppEvent` carries its own
 * `topic`; consumers switch on `payload`.
 */
export function onAppEvent(handler: (event: AppEvent) => void): Promise<UnlistenFn> {
  return listen<AppEvent>("ns://event", (msg) => handler(msg.payload));
}

export { Channel };
