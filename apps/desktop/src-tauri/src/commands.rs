//! The `#[tauri::command]` surface: thin handlers that delegate to the services
//! and map domain errors to the wire `IpcError` via `ns_ipc::map_ipc`.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use ns_connection::{fetch_access, publish_access, Access};
use ns_core::{SavedRequestId, SavedRequestRepo, SettingsRepo, SubscriptionId};
use ns_ipc::{map_ipc, to_ipc_error};
use ns_types::{
    AckRequest, AppInfo, ConnectRequest, ConnectionProfile, ConnectionRef, ConnectionStatusDto,
    ConnectionSummary, ConnzDto, ConnzRequest, ConsumerInfoDto, CreateConsumerRequest,
    CreateProfileRequest, CreateSavedRequestRequest, CreateStreamRequest, DeleteBucketRequest,
    DeleteConsumerRequest, DeleteMessageRequest, DeleteObjectRequest, DeleteProfileRequest,
    DeleteSavedRequestRequest, DeleteStreamRequest, ErrorCode, FetchMessagesRequest,
    FetchMessagesResponse, GetMessagesRequest, GetMessagesResponse, GetObjectRequest,
    GetObjectResponse, GetStreamRequest, HealthStatus, IpcError, JsAccountInfoDto,
    JsAccountInfoRequest, KvCreateBucketRequest, KvDeleteRequest, KvGetRequest, KvGetResponse,
    KvHistoryRequest, KvHistoryResponse, KvPutRequest, KvPutResponse, KvWatchEvent, KvWatchRequest,
    ListBucketsRequest, ListBucketsResponse, ListConnectionsResponse, ListConsumersRequest,
    ListConsumersResponse, ListKeysRequest, ListKeysResponse, ListObjectBucketsRequest,
    ListObjectBucketsResponse, ListObjectsRequest, ListObjectsResponse, ListProfilesResponse,
    ListSavedRequestsResponse, ListStreamsRequest, ListStreamsResponse, LogRecordDto, MessageView,
    MonitorRequest, ObjectCreateBucketRequest, ObjectInfoDto, ObjectProgress, ObjectPutRequest,
    ObjectStreamRequest, PauseConsumerRequest, PublishRequest, PurgeStreamRequest,
    PurgeStreamResponse, RequestRequest, ResumeConsumerRequest, SavedRequestDto,
    SessionIdentityDto, Settings, StreamInfoDto, StreamSubjectsRequest, StreamSubjectsResponse,
    SubStreamEvent, SubscribeRequest, SubscriptionHandle, UnsubscribeRequest,
    UpdateConsumerRequest, UpdateProfileRequest, UpdateSavedRequestRequest, UpdateSettingsRequest,
    UpdateStreamRequest, VarzDto,
};
use tauri::ipc::Channel;
use tauri::State;

use crate::state::AppState;

// --- app / settings ---------------------------------------------------------

#[tauri::command]
pub fn app_info(app: tauri::AppHandle) -> Result<AppInfo, IpcError> {
    Ok(AppInfo {
        // The version the updater compares against, so the two can't disagree.
        version: app.package_info().version.to_string(),
        app_schema_version: ns_types::APP_SCHEMA_VERSION,
        plugin_api_version: "0.1.0".to_owned(),
        storage_schema_version: 1,
        os: std::env::consts::OS.to_owned(),
        arch: std::env::consts::ARCH.to_owned(),
        build_channel: if cfg!(debug_assertions) {
            "dev"
        } else {
            "stable"
        }
        .to_owned(),
    })
}

#[tauri::command]
pub async fn app_health(state: State<'_, AppState>) -> Result<HealthStatus, IpcError> {
    let uptime_ms = u64::try_from(state.started_at.elapsed().as_millis()).unwrap_or(u64::MAX);
    let active =
        u32::try_from(state.connections.list_connections().await.len()).unwrap_or(u32::MAX);
    Ok(HealthStatus {
        healthy: true,
        uptime_ms,
        active_connections: active,
    })
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<Settings, IpcError> {
    let stored = map_ipc(state.settings_repo.load().await)?;
    Ok(stored.unwrap_or_else(ns_core::default_settings))
}

#[tauri::command]
pub async fn settings_update(
    req: UpdateSettingsRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(state.settings_repo.save(&req.settings).await)
}

/// The interface size chosen in Appearance, as a percentage.
static UI_SCALE_PERCENT: AtomicU32 = AtomicU32::new(100);

/// The same as a zoom factor, for the Linux zoom guard in `main.rs`.
pub fn ui_scale() -> f64 {
    f64::from(UI_SCALE_PERCENT.load(Ordering::Relaxed)) / 100.0
}

#[tauri::command]
pub fn ui_set_scale(req: u32, webview: tauri::Webview) -> Result<(), IpcError> {
    UI_SCALE_PERCENT.store(req.clamp(80, 150), Ordering::Relaxed);
    webview
        .set_zoom(ui_scale())
        .map_err(|e| IpcError::new(ErrorCode::Internal, e.to_string(), false))
}

#[tauri::command]
pub async fn log_query(
    limit: usize,
    state: State<'_, AppState>,
) -> Result<Vec<LogRecordDto>, IpcError> {
    Ok(state.log_store.query(limit, None))
}

// --- connections ------------------------------------------------------------

#[tauri::command]
pub async fn connection_list_profiles(
    state: State<'_, AppState>,
) -> Result<ListProfilesResponse, IpcError> {
    let profiles = map_ipc(state.connections.list_profiles().await)?;
    Ok(ListProfilesResponse { profiles })
}

#[tauri::command]
pub async fn connection_create_profile(
    req: CreateProfileRequest,
    state: State<'_, AppState>,
) -> Result<ConnectionProfile, IpcError> {
    map_ipc(state.connections.create_profile(req.profile).await)
}

#[tauri::command]
pub async fn connection_update_profile(
    req: UpdateProfileRequest,
    state: State<'_, AppState>,
) -> Result<ConnectionProfile, IpcError> {
    map_ipc(state.connections.update_profile(req.profile).await)
}

#[tauri::command]
pub async fn connection_delete_profile(
    req: DeleteProfileRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(state.connections.delete_profile(&req.id).await)
}

#[tauri::command]
pub async fn connection_connect(
    req: ConnectRequest,
    state: State<'_, AppState>,
) -> Result<ConnectionSummary, IpcError> {
    map_ipc(state.connections.connect(&req.profile_id).await)
}

#[tauri::command]
pub async fn connection_disconnect(
    req: ConnectionRef,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(state.connections.disconnect(&req.connection_id).await)
}

#[tauri::command]
pub async fn connection_list(
    state: State<'_, AppState>,
) -> Result<ListConnectionsResponse, IpcError> {
    Ok(ListConnectionsResponse {
        connections: state.connections.list_connections().await,
    })
}

#[tauri::command]
pub async fn connection_get_status(
    req: ConnectionRef,
    state: State<'_, AppState>,
) -> Result<Option<ConnectionStatusDto>, IpcError> {
    Ok(state.connections.get_status(&req.connection_id).await)
}

// --- pub/sub ----------------------------------------------------------------

#[tauri::command]
pub async fn pubsub_publish(
    req: PublishRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    let access = publish_access(&req.subject, !req.payload.is_empty());
    map_ipc(state.connections.require(&req.connection_id, access).await)?;
    map_ipc(state.pubsub.publish(req).await)
}

#[tauri::command]
pub async fn pubsub_request(
    req: RequestRequest,
    state: State<'_, AppState>,
) -> Result<MessageView, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.pubsub.request(req).await)
}

/// Open a streaming subscription. Each decoded message (and a final `ended`) is
/// delivered on `on_event` (a Tauri Channel). Cancel with `pubsub_unsubscribe`.
#[tauri::command]
pub async fn pubsub_subscribe(
    req: SubscribeRequest,
    on_event: Channel<SubStreamEvent>,
    state: State<'_, AppState>,
) -> Result<SubscriptionHandle, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    // A queue group takes messages away from the other members: that changes
    // what the real workers receive, so it isn't just watching.
    if req.queue_group.as_deref().is_some_and(|q| !q.is_empty()) {
        map_ipc(
            state
                .connections
                .require(&req.connection_id, Access::Write)
                .await,
        )?;
    }
    let mut subscription = map_ipc(state.pubsub.open_subscription(&req).await)?;
    let subscription_id = SubscriptionId::new().to_string();
    let cancel = state.subscriptions.register(&subscription_id);
    let backlog = state.backlogs.register(&subscription_id);
    let pubsub = state.pubsub.clone();
    let registry = state.subscriptions.clone();
    let backlogs = state.backlogs.clone();
    let task_id = subscription_id.clone();

    tauri::async_runtime::spawn(async move {
        let mut seq: u64 = 0;
        // The UI confirms what arrives; while too much is unconfirmed nothing
        // more is sent, and it is told how much was left out.
        let mut report = tokio::time::interval(Duration::from_millis(500));
        loop {
            tokio::select! {
                () = cancel.cancelled() => {
                    let _ = subscription.unsubscribe().await;
                    break;
                }
                _ = report.tick() => {
                    if let Some(skipped) = backlog.take_skipped() {
                        if on_event.send(SubStreamEvent::Skipped(skipped)).is_err() {
                            break;
                        }
                    }
                }
                message = subscription.next() => match message {
                    Some(msg) => {
                        seq += 1;
                        if !backlog.try_add(msg.payload.len() as u64) {
                            continue;
                        }
                        if on_event.send(SubStreamEvent::Message(pubsub.view(seq, &msg))).is_err() {
                            break; // the WebView listener went away
                        }
                    }
                    None => {
                        if let Some(skipped) = backlog.take_skipped() {
                            let _ = on_event.send(SubStreamEvent::Skipped(skipped));
                        }
                        // e.g. the server refused the subscription (ADR-0023 §2.3).
                        if let Some(err) = subscription.take_error() {
                            let _ = on_event.send(SubStreamEvent::Error(to_ipc_error(&err)));
                        }
                        let _ = on_event.send(SubStreamEvent::Ended);
                        break;
                    }
                }
            }
        }
        registry.remove(&task_id);
        backlogs.remove(&task_id);
    });

    Ok(SubscriptionHandle { subscription_id })
}

/// The UI has received this much of a subscription.
#[tauri::command]
pub async fn pubsub_ack(req: AckRequest, state: State<'_, AppState>) -> Result<(), IpcError> {
    if let Some(backlog) = state.backlogs.get(&req.subscription_id) {
        backlog.confirm(req.messages, req.bytes);
    }
    Ok(())
}

#[tauri::command]
pub async fn pubsub_unsubscribe(
    req: UnsubscribeRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    state.subscriptions.cancel(&req.subscription_id);
    Ok(())
}

// --- jetstream: streams ------------------------------------------------------

#[tauri::command]
pub async fn js_list_streams(
    req: ListStreamsRequest,
    state: State<'_, AppState>,
) -> Result<ListStreamsResponse, IpcError> {
    map_ipc(state.jetstream.list_streams(req).await)
}

#[tauri::command]
pub async fn js_get_stream(
    req: GetStreamRequest,
    state: State<'_, AppState>,
) -> Result<StreamInfoDto, IpcError> {
    map_ipc(state.jetstream.get_stream(req).await)
}

#[tauri::command]
pub async fn js_create_stream(
    req: CreateStreamRequest,
    state: State<'_, AppState>,
) -> Result<StreamInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.create_stream(req).await)
}

#[tauri::command]
pub async fn js_update_stream(
    req: UpdateStreamRequest,
    state: State<'_, AppState>,
) -> Result<StreamInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.update_stream(req).await)
}

#[tauri::command]
pub async fn js_delete_stream(
    req: DeleteStreamRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.delete_stream(req).await)
}

#[tauri::command]
pub async fn js_purge_stream(
    req: PurgeStreamRequest,
    state: State<'_, AppState>,
) -> Result<PurgeStreamResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.purge_stream(req).await)
}

// --- jetstream: consumers ----------------------------------------------------

#[tauri::command]
pub async fn js_stream_subjects(
    req: StreamSubjectsRequest,
    state: State<'_, AppState>,
) -> Result<StreamSubjectsResponse, IpcError> {
    map_ipc(state.jetstream.stream_subjects(req).await)
}

#[tauri::command]
pub async fn js_list_consumers(
    req: ListConsumersRequest,
    state: State<'_, AppState>,
) -> Result<ListConsumersResponse, IpcError> {
    map_ipc(state.jetstream.list_consumers(req).await)
}

#[tauri::command]
pub async fn js_create_consumer(
    req: CreateConsumerRequest,
    state: State<'_, AppState>,
) -> Result<ConsumerInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.create_consumer(req).await)
}

#[tauri::command]
pub async fn js_update_consumer(
    req: UpdateConsumerRequest,
    state: State<'_, AppState>,
) -> Result<ConsumerInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.update_consumer(req).await)
}

#[tauri::command]
pub async fn js_delete_consumer(
    req: DeleteConsumerRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.delete_consumer(req).await)
}

#[tauri::command]
pub async fn js_fetch_messages(
    req: FetchMessagesRequest,
    state: State<'_, AppState>,
) -> Result<FetchMessagesResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    // A consumer that won't deliver a message again also needs write access.
    let listed = map_ipc(
        state
            .jetstream
            .list_consumers(ListConsumersRequest {
                connection_id: req.connection_id.clone(),
                stream_name: req.stream.clone(),
            })
            .await,
    )?;
    if let Some(info) = listed
        .consumers
        .iter()
        .find(|c| c.name == req.consumer.trim())
    {
        let access = fetch_access(&info.ack_policy, info.max_deliver);
        map_ipc(state.connections.require(&req.connection_id, access).await)?;
    }
    map_ipc(state.jetstream.fetch_messages(req).await)
}

// --- monitoring --------------------------------------------------------------

#[tauri::command]
pub async fn monitor_varz(
    req: MonitorRequest,
    state: State<'_, AppState>,
) -> Result<VarzDto, IpcError> {
    if let Some(id) = &req.connection_id {
        map_ipc(state.connections.require(id, Access::Read).await)?;
    }
    map_ipc(state.monitor.varz(&req.base_url).await)
}

#[tauri::command]
pub async fn monitor_connz(
    req: ConnzRequest,
    state: State<'_, AppState>,
) -> Result<ConnzDto, IpcError> {
    if let Some(id) = &req.connection_id {
        map_ipc(state.connections.require(id, Access::Read).await)?;
    }
    map_ipc(
        state
            .monitor
            .connz(&req.base_url, req.details.unwrap_or(false))
            .await,
    )
}

#[tauri::command]
pub async fn js_pause_consumer(
    req: PauseConsumerRequest,
    state: State<'_, AppState>,
) -> Result<ConsumerInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.pause_consumer(req).await)
}

#[tauri::command]
pub async fn js_resume_consumer(
    req: ResumeConsumerRequest,
    state: State<'_, AppState>,
) -> Result<ConsumerInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.resume_consumer(req).await)
}

// --- jetstream: key-value ----------------------------------------------------

#[tauri::command]
pub async fn js_kv_history(
    req: KvHistoryRequest,
    state: State<'_, AppState>,
) -> Result<KvHistoryResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    map_ipc(state.jetstream.kv_history(req).await)
}

/// Watch a KV bucket: every change made from now on arrives on `on_event`.
/// Cancel with `pubsub_unsubscribe`.
#[tauri::command]
pub async fn js_kv_watch(
    req: KvWatchRequest,
    on_event: Channel<KvWatchEvent>,
    state: State<'_, AppState>,
) -> Result<SubscriptionHandle, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    let mut watch = map_ipc(state.jetstream.kv_watch(req).await)?;

    let subscription_id = SubscriptionId::new().to_string();
    let cancel = state.subscriptions.register(&subscription_id);
    let backlog = state.backlogs.register(&subscription_id);
    let registry = state.subscriptions.clone();
    let backlogs = state.backlogs.clone();
    let task_id = subscription_id.clone();

    tauri::async_runtime::spawn(async move {
        let mut report = tokio::time::interval(Duration::from_millis(500));
        loop {
            tokio::select! {
                () = cancel.cancelled() => break,
                _ = report.tick() => {
                    if let Some(skipped) = backlog.take_skipped() {
                        if on_event.send(KvWatchEvent::Skipped(skipped)).is_err() {
                            break;
                        }
                    }
                }
                change = watch.next() => match change {
                    Some(Ok(entry)) => {
                        if !backlog.try_add(entry.value_base64.len() as u64) {
                            continue;
                        }
                        if on_event.send(KvWatchEvent::Change(entry)).is_err() {
                            break; // the WebView listener went away
                        }
                    }
                    Some(Err(err)) => {
                        let _ = on_event.send(KvWatchEvent::Error(to_ipc_error(&err)));
                        let _ = on_event.send(KvWatchEvent::Ended);
                        break;
                    }
                    None => {
                        let _ = on_event.send(KvWatchEvent::Ended);
                        break;
                    }
                }
            }
        }
        registry.remove(&task_id);
        backlogs.remove(&task_id);
    });

    Ok(SubscriptionHandle { subscription_id })
}

#[tauri::command]
pub async fn js_kv_delete_bucket(
    req: DeleteBucketRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.kv_delete_bucket(req).await)
}

#[tauri::command]
pub async fn js_object_delete_bucket(
    req: DeleteBucketRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.object_delete_bucket(req).await)
}

#[tauri::command]
pub async fn js_list_buckets(
    req: ListBucketsRequest,
    state: State<'_, AppState>,
) -> Result<ListBucketsResponse, IpcError> {
    map_ipc(state.jetstream.list_buckets(req).await)
}

#[tauri::command]
pub async fn js_kv_keys(
    req: ListKeysRequest,
    state: State<'_, AppState>,
) -> Result<ListKeysResponse, IpcError> {
    map_ipc(state.jetstream.kv_keys(req).await)
}

#[tauri::command]
pub async fn js_kv_get(
    req: KvGetRequest,
    state: State<'_, AppState>,
) -> Result<KvGetResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    map_ipc(state.jetstream.kv_get(req).await)
}

#[tauri::command]
pub async fn js_kv_put(
    req: KvPutRequest,
    state: State<'_, AppState>,
) -> Result<KvPutResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.kv_put(req).await)
}

#[tauri::command]
pub async fn js_kv_delete(
    req: KvDeleteRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.kv_delete(req).await)
}

#[tauri::command]
pub async fn js_kv_create_bucket(
    req: KvCreateBucketRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.kv_create_bucket(req).await)
}

// --- connection: ping (RTT) --------------------------------------------------

#[tauri::command]
pub async fn connection_ping(
    req: ConnectionRef,
    state: State<'_, AppState>,
) -> Result<u64, IpcError> {
    map_ipc(state.connections.ping(&req.connection_id).await)
}

/// Who the server says this connection is, and what it may do (ADR-0023 §2.1).
#[tauri::command]
pub async fn connection_identity(
    req: ConnectionRef,
    state: State<'_, AppState>,
) -> Result<SessionIdentityDto, IpcError> {
    map_ipc(state.connections.identity(&req.connection_id).await)
}

// --- jetstream: message browser ----------------------------------------------

#[tauri::command]
pub async fn js_get_messages(
    req: GetMessagesRequest,
    state: State<'_, AppState>,
) -> Result<GetMessagesResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    map_ipc(state.jetstream.get_messages(req).await)
}

#[tauri::command]
pub async fn js_account_info(
    req: JsAccountInfoRequest,
    state: State<'_, AppState>,
) -> Result<JsAccountInfoDto, IpcError> {
    map_ipc(state.jetstream.account_info(req).await)
}

#[tauri::command]
pub async fn js_delete_message(
    req: DeleteMessageRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.delete_message(req).await)
}

// --- jetstream: object store -------------------------------------------------

#[tauri::command]
pub async fn js_list_object_buckets(
    req: ListObjectBucketsRequest,
    state: State<'_, AppState>,
) -> Result<ListObjectBucketsResponse, IpcError> {
    map_ipc(state.jetstream.list_object_buckets(req).await)
}

#[tauri::command]
pub async fn js_list_objects(
    req: ListObjectsRequest,
    state: State<'_, AppState>,
) -> Result<ListObjectsResponse, IpcError> {
    map_ipc(state.jetstream.list_objects(req).await)
}

#[tauri::command]
pub async fn js_get_object(
    req: GetObjectRequest,
    state: State<'_, AppState>,
) -> Result<GetObjectResponse, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    map_ipc(state.jetstream.get_object(req).await)
}

#[tauri::command]
pub async fn js_delete_object(
    req: DeleteObjectRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.delete_object(req).await)
}

#[tauri::command]
pub async fn js_object_create_bucket(
    req: ObjectCreateBucketRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.object_create_bucket(req).await)
}

#[tauri::command]
pub async fn js_object_put(
    req: ObjectPutRequest,
    state: State<'_, AppState>,
) -> Result<ObjectInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    map_ipc(state.jetstream.object_put(req).await)
}

/// Stream a local file into an object (uncapped). Progress ticks arrive on
/// `on_progress` (a Tauri Channel); resolves with the stored object info.
#[tauri::command]
pub async fn js_object_put_file(
    req: ObjectStreamRequest,
    on_progress: Channel<ObjectProgress>,
    state: State<'_, AppState>,
) -> Result<ObjectInfoDto, IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Write)
            .await,
    )?;
    let cb = move |bytes: u64, total: u64| {
        let _ = on_progress.send(ObjectProgress {
            bytes,
            total,
            done: bytes >= total,
        });
    };
    map_ipc(state.jetstream.object_put_file(req, &cb).await)
}

/// Stream an object to a local file (uncapped). Progress ticks arrive on
/// `on_progress` (a Tauri Channel).
#[tauri::command]
pub async fn js_object_get_file(
    req: ObjectStreamRequest,
    on_progress: Channel<ObjectProgress>,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(
        state
            .connections
            .require(&req.connection_id, Access::Read)
            .await,
    )?;
    let cb = move |bytes: u64, total: u64| {
        let _ = on_progress.send(ObjectProgress {
            bytes,
            total,
            done: bytes >= total,
        });
    };
    map_ipc(state.jetstream.object_get_file(req, &cb).await)
}

// --- saved requests -----------------------------------------------------------

#[tauri::command]
pub async fn saved_requests_list(
    state: State<'_, AppState>,
) -> Result<ListSavedRequestsResponse, IpcError> {
    let requests = map_ipc(state.saved_requests.list().await)?;
    Ok(ListSavedRequestsResponse { requests })
}

#[tauri::command]
pub async fn saved_requests_create(
    req: CreateSavedRequestRequest,
    state: State<'_, AppState>,
) -> Result<SavedRequestDto, IpcError> {
    let input = req.saved_request;
    let request = SavedRequestDto {
        id: SavedRequestId::new().to_string(),
        name: input.name,
        subject: input.subject,
        mode: input.mode,
        payload: input.payload,
        encoding: input.encoding,
        headers: input.headers,
        timeout_ms: input.timeout_ms,
        format: input.format,
    };
    map_ipc(state.saved_requests.upsert(&request).await)?;
    Ok(request)
}

#[tauri::command]
pub async fn saved_requests_update(
    req: UpdateSavedRequestRequest,
    state: State<'_, AppState>,
) -> Result<SavedRequestDto, IpcError> {
    let request = req.saved_request;
    map_ipc(state.saved_requests.upsert(&request).await)?;
    Ok(request)
}

#[tauri::command]
pub async fn saved_requests_delete(
    req: DeleteSavedRequestRequest,
    state: State<'_, AppState>,
) -> Result<(), IpcError> {
    map_ipc(state.saved_requests.delete(&req.id).await)
}
