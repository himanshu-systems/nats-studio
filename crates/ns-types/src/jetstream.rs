//! JetStream wire contract: stream configuration, live state, info, and the
//! request/response DTOs for list / get / create / delete / purge. Additive-only;
//! shared with the frontend via typeshare. Unlimited limits are modelled as
//! `Option<U64>` (`None` = unlimited) rather than the `-1` sentinel the server
//! uses on the wire.

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::{MessageHeader, U64};

/// Where a stream keeps its data. Mirrors async-nats `StorageType`.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamStorage {
    File,
    Memory,
}

/// How messages are retained in a stream. Mirrors async-nats `RetentionPolicy`.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamRetention {
    Limits,
    Interest,
    WorkQueue,
}

/// What happens when a stream reaches its limits. Mirrors async-nats `DiscardPolicy`.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamDiscard {
    Old,
    New,
}

/// The editable configuration of a JetStream stream.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamConfigDto {
    pub name: String,
    pub subjects: Vec<String>,
    pub retention: StreamRetention,
    pub storage: StreamStorage,
    pub discard: StreamDiscard,
    /// Max messages before the discard policy kicks in. `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_messages: Option<U64>,
    /// Max total bytes before the discard policy kicks in. `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_bytes: Option<U64>,
    /// Max age of any message, in milliseconds. `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age_ms: Option<U64>,
    /// Largest accepted message size, in bytes. `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_message_size: Option<U64>,
    /// Number of replicas (clustered JetStream). `0` lets the server default it.
    pub num_replicas: U64,
    /// Duplicate-tracking window, in milliseconds. `None` = server default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duplicate_window_ms: Option<U64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Live metrics for a stream.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStateDto {
    pub messages: U64,
    pub bytes: U64,
    pub first_seq: U64,
    pub last_seq: U64,
    pub consumer_count: U64,
    pub num_subjects: U64,
    pub num_deleted: U64,
}

/// A stream's configuration plus its current state.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfoDto {
    pub config: StreamConfigDto,
    pub state: StreamStateDto,
    /// RFC-3339 stream creation timestamp.
    pub created_rfc3339: String,
    /// Cluster name, if the stream is clustered.
    pub cluster: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListStreamsRequest {
    pub connection_id: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListStreamsResponse {
    pub streams: Vec<StreamInfoDto>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetStreamRequest {
    pub connection_id: String,
    pub name: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateStreamRequest {
    pub connection_id: String,
    pub config: StreamConfigDto,
}

/// Change an existing stream. The adapter overlays these fields onto the
/// stream's live config, so settings Studio does not model (sources, mirror,
/// metadata, deny-delete, ...) are kept. The service rejects the changes the
/// server never allows: name, storage, and retention to or from `workQueue`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStreamRequest {
    pub connection_id: String,
    pub config: StreamConfigDto,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteStreamRequest {
    pub connection_id: String,
    pub name: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeStreamRequest {
    pub connection_id: String,
    pub name: String,
    /// Purge only messages on this subject.
    pub filter: Option<String>,
    /// Keep this many of the newest messages, purge the rest.
    pub keep: Option<U64>,
    /// Purge up to (but not including) this sequence.
    pub up_to_seq: Option<U64>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeStreamResponse {
    pub purged: U64,
}

/// A JetStream consumer's config summary plus its live delivery/ack counters.
/// `deliverPolicy`/`ackPolicy` are lowercase string tags of the async-nats enums.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerInfoDto {
    // `None` is left out, never sent as `null`: the TypeScript type says these
    // fields may be missing, and the UI tests for `undefined`.
    pub name: String,
    pub stream_name: String,
    /// `Some` for durable consumers, `None` for ephemeral.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub durable_name: Option<String>,
    /// `true` if this consumer can be fetched from (no `deliver_subject`
    /// configured). `false` = a push consumer — Consumer Lab can't pull from
    /// it; messages arrive on its deliver subject instead.
    pub is_pull: bool,
    /// Push consumers only: the subject messages are delivered to — watch it
    /// with Live Tail. `None` for pull consumers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deliver_subject: Option<String>,
    pub deliver_policy: String,
    pub ack_policy: String,
    /// The single subject filter, if any (empty on the wire -> `None`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_subject: Option<String>,
    /// Every subject filter, whether the consumer has one or several. Empty =
    /// all of the stream's subjects.
    #[serde(default)]
    pub filter_subjects: Vec<String>,
    /// `true` while delivery is paused (NATS 2.11+).
    #[serde(default)]
    pub paused: bool,
    /// Whole seconds until a paused consumer resumes by itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_remaining_seconds: Option<U64>,
    pub num_pending: U64,
    pub num_ack_pending: U64,
    pub num_redelivered: U64,
    pub num_waiting: U64,
    pub ack_floor_stream_seq: U64,
    pub delivered_stream_seq: U64,
    /// Push consumers only: the queue group delivering to `deliver_subject`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deliver_group: Option<String>,
    /// Max delivery attempts; `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_deliver: Option<U64>,
    /// Redelivery wait in whole seconds; `None` = not reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ack_wait_seconds: Option<U64>,
    /// Max unacknowledged messages in flight; `None` = unlimited.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_ack_pending: Option<U64>,
    /// Starting sequence for `byStartSequence` (immutable after creation).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opt_start_seq: Option<U64>,
    /// Starting time (RFC 3339) for `byStartTime` (immutable after creation).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opt_start_time: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListConsumersRequest {
    pub connection_id: String,
    pub stream_name: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListConsumersResponse {
    pub consumers: Vec<ConsumerInfoDto>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteConsumerRequest {
    pub connection_id: String,
    pub stream_name: String,
    pub name: String,
}

/// Stop a consumer's delivery for `seconds` (NATS 2.11+). It resumes by itself.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseConsumerRequest {
    pub connection_id: String,
    pub stream_name: String,
    pub name: String,
    pub seconds: U64,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeConsumerRequest {
    pub connection_id: String,
    pub stream_name: String,
    pub name: String,
}

/// The editable configuration for creating a durable consumer, pull or push.
/// `ackPolicy` / `deliverPolicy` are lowercase string tags mapped to the
/// async-nats enums by the adapter (unknown -> `explicit` / `all`).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerConfigDto {
    pub durable_name: String,
    /// Single subject filter; `None` = all subjects on the stream.
    pub filter_subject: Option<String>,
    /// One of `none` | `all` | `explicit`.
    pub ack_policy: String,
    /// One of `all` | `last` | `new` | `lastPerSubject` | `byStartSequence` | `byStartTime`.
    pub deliver_policy: String,
    /// Starting stream sequence when `deliver_policy` is `byStartSequence`. Ignored otherwise.
    pub opt_start_seq: Option<U64>,
    /// Starting time (RFC 3339) when `deliver_policy` is `byStartTime`. Ignored otherwise.
    pub opt_start_time: Option<String>,
    /// `Some(subject)` creates a push consumer that delivers to that subject
    /// as messages arrive; `None` creates a pull consumer (fetched on demand
    /// from Consumer Lab).
    pub deliver_subject: Option<String>,
    /// Push consumers only: queue group for load-balancing across multiple
    /// subscribers to `deliver_subject`. Ignored for pull consumers.
    pub deliver_group: Option<String>,
    /// Max delivery attempts before giving up. `None` = unlimited (`-1` on the wire).
    pub max_deliver: Option<U64>,
    /// Redelivery wait, in seconds. `None` / `0` = server default.
    pub ack_wait_seconds: Option<U64>,
    /// Max unacknowledged messages in flight. `None` = server default (1000).
    #[serde(default)]
    pub max_ack_pending: Option<U64>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateConsumerRequest {
    pub connection_id: String,
    pub stream_name: String,
    pub config: ConsumerConfigDto,
}

/// Change an existing durable consumer. Only the mutable fields take effect;
/// the service rejects changes to `ackPolicy`, `deliverPolicy`, the start
/// position and pull <-> push, which the server never allows. Fails if the
/// consumer does not exist (it is never created by an update).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConsumerRequest {
    pub connection_id: String,
    pub stream_name: String,
    pub config: ConsumerConfigDto,
}

// --- Message browser --------------------------------------------------------

/// A single stored JetStream message, fetched by sequence for the browser.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredMessageDto {
    pub seq: U64,
    pub subject: String,
    /// RFC-3339 store timestamp.
    pub time_rfc3339: String,
    /// The raw payload bytes, base64-encoded.
    pub payload_base64: String,
    pub size: U64,
    pub headers: Vec<MessageHeader>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetMessagesRequest {
    pub connection_id: String,
    pub stream: String,
    /// First sequence to read from (clamped up to the stream's first seq).
    pub start_seq: U64,
    /// Max messages to return; the adapter caps this at 200.
    pub limit: u32,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetMessagesResponse {
    pub messages: Vec<StoredMessageDto>,
    pub first_seq: U64,
    pub last_seq: U64,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteMessageRequest {
    pub connection_id: String,
    pub stream: String,
    pub seq: U64,
}

// --- Consumer Lab (pull fetch) ----------------------------------------------

/// A single message pulled from a pull consumer, left un-acked. The UI acks by
/// publishing `+ACK` / `-NAK` / `+TERM` to `ackSubject` (the ACK reply subject).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedMessageDto {
    pub stream_seq: U64,
    pub num_delivered: U64,
    pub subject: String,
    /// The raw payload bytes, base64-encoded.
    pub payload_base64: String,
    pub size: U64,
    /// The message's ACK reply subject; publish `+ACK`/`-NAK`/`+TERM` here.
    /// Empty when the consumer asks for no acks.
    pub ack_subject: String,
    pub headers: Vec<MessageHeader>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchMessagesRequest {
    pub connection_id: String,
    pub stream: String,
    pub consumer: String,
    /// Number of messages to pull; the adapter caps this at 100.
    pub batch: u32,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchMessagesResponse {
    pub messages: Vec<FetchedMessageDto>,
    /// Why the batch ended early, as the server reported it (e.g. max ack
    /// pending reached). `None` when it ended normally (full batch, or no
    /// more messages before the wait expired).
    #[serde(default)]
    pub stopped_reason: Option<String>,
}

// --- Stream subjects -------------------------------------------------------

/// The concrete subjects a stream holds messages on, for subject suggestions.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSubjectsRequest {
    pub connection_id: String,
    pub stream: String,
    /// Subject filter (wildcards allowed); `None` = every subject (`>`).
    pub filter: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectCountDto {
    pub subject: String,
    /// Messages currently stored on this subject.
    pub messages: U64,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamSubjectsResponse {
    /// Most messages first.
    pub subjects: Vec<SubjectCountDto>,
    /// `true` when the stream has more subjects than were returned.
    pub truncated: bool,
}

// --- Account info / capabilities -------------------------------------------

/// The account's JetStream usage, limits and API level, from `$JS.API.INFO`.
///
/// `api_level` is the server's JetStream API level (ADR-44): 0 for servers
/// before 2.11 (which don't report one), 1 for 2.11, 2 for 2.12, and higher for
/// later lines. The UI gates newer JetStream fields and actions on it, because
/// since 2.12 the server rejects request fields it doesn't understand.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsAccountInfoDto {
    pub api_level: u32,
    /// JetStream domain, if the server runs in one.
    pub domain: Option<String>,
    /// Bytes of memory / file storage in use.
    pub memory: U64,
    pub storage: U64,
    pub streams: u32,
    pub consumers: u32,
    /// Account limits; `None` means unlimited.
    pub max_memory: Option<U64>,
    pub max_storage: Option<U64>,
    pub max_streams: Option<u32>,
    pub max_consumers: Option<u32>,
    /// JetStream API requests from this account, and how many failed.
    pub api_total: U64,
    pub api_errors: U64,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JsAccountInfoRequest {
    pub connection_id: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A `null` here once blanked the app: the UI treats only a missing field
    /// as "not set".
    #[test]
    fn unset_consumer_fields_are_left_out_of_the_json() {
        let info = ConsumerInfoDto {
            name: "worker".into(),
            stream_name: "orders".into(),
            durable_name: None,
            is_pull: true,
            deliver_subject: None,
            deliver_policy: "all".into(),
            ack_policy: "explicit".into(),
            filter_subject: None,
            filter_subjects: Vec::new(),
            paused: false,
            pause_remaining_seconds: None,
            num_pending: 0,
            num_ack_pending: 0,
            num_redelivered: 0,
            num_waiting: 0,
            ack_floor_stream_seq: 0,
            delivered_stream_seq: 0,
            deliver_group: None,
            max_deliver: None,
            ack_wait_seconds: None,
            max_ack_pending: None,
            opt_start_seq: None,
            opt_start_time: None,
        };
        let json = serde_json::to_value(&info).expect("serializes");
        let nulls: Vec<&String> = json
            .as_object()
            .expect("an object")
            .iter()
            .filter(|(_, v)| v.is_null())
            .map(|(k, _)| k)
            .collect();
        assert!(nulls.is_empty(), "sent as null: {nulls:?}");
    }
}
