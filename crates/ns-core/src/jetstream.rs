//! The JetStream management **port**: the trait seam feature services depend on
//! to operate on streams over a live connection. The `async-nats` JetStream
//! adapter (`ns-nats`) implements it; `ns-jetstream` depends only on this port +
//! the DTOs, so it never links `async-nats` (spine single-import confinement).

use async_trait::async_trait;
use ns_types::{
    ConsumerConfigDto, ConsumerInfoDto, ErrorCode, FetchMessagesResponse, GetMessagesResponse,
    GetObjectResponse, JsAccountInfoDto, KvBucketDto, KvEntryDto, KvRevisionDto, ObjectBucketDto,
    ObjectInfoDto, StreamConfigDto, StreamInfoDto, SubjectCountDto,
};

use crate::CoreError;

/// A stream purge specification. `keep` and `up_to_seq` are mutually exclusive at
/// the server; the adapter prefers `keep`, then `up_to_seq`, else purges all.
#[derive(Debug, Clone, Default)]
pub struct PurgeSpec {
    /// Purge only messages on this subject.
    pub filter: Option<String>,
    /// Keep this many of the newest messages, purge the rest.
    pub keep: Option<u64>,
    /// Purge up to (but not including) this sequence.
    pub up_to_seq: Option<u64>,
}

/// Management operations on JetStream streams, resolved from a live client.
/// A running watch on a KV bucket. Dropping it stops the watch.
#[async_trait]
pub trait KvWatch: Send {
    /// The next change; `None` once the watch has ended.
    async fn next(&mut self) -> Option<Result<KvRevisionDto, CoreError>>;
}

#[async_trait]
pub trait JetStreamManager: Send + Sync {
    /// The account's JetStream usage, limits and API level (`$JS.API.INFO`).
    async fn account_info(&self) -> Result<JsAccountInfoDto, CoreError>;
    /// All streams' info for the account.
    async fn list_streams(&self) -> Result<Vec<StreamInfoDto>, CoreError>;
    /// Info for a single stream by name.
    async fn get_stream(&self, name: &str) -> Result<StreamInfoDto, CoreError>;
    /// Create a stream from the given configuration.
    async fn create_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError>;
    /// Change an existing stream. The DTO's fields are overlaid onto the
    /// stream's live config, so settings the DTO does not model (sources,
    /// mirror, metadata, deny-delete, TTLs, ...) are kept as they are.
    async fn update_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError>;
    /// Delete a stream by name.
    async fn delete_stream(&self, name: &str) -> Result<(), CoreError>;
    /// Purge messages from a stream; returns the number of purged messages.
    async fn purge_stream(&self, name: &str, spec: PurgeSpec) -> Result<u64, CoreError>;
    /// Up to `limit` concrete subjects holding messages in `stream` that match
    /// `filter`, with message counts; `true` if more were available.
    async fn stream_subjects(
        &self,
        stream: &str,
        filter: &str,
        limit: usize,
    ) -> Result<(Vec<SubjectCountDto>, bool), CoreError>;
    /// All consumers of a given stream.
    async fn list_consumers(&self, stream: &str) -> Result<Vec<ConsumerInfoDto>, CoreError>;
    /// Create a durable pull consumer on a stream from the given configuration.
    async fn create_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError>;
    /// Change an existing durable consumer (`config.durable_name`). Only the
    /// fields the config models are overlaid onto the consumer's live config;
    /// everything else (backoff, metadata, ...) is kept. Never creates one.
    async fn update_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError>;
    /// Delete a consumer from a stream by name.
    async fn delete_consumer(&self, stream: &str, name: &str) -> Result<(), CoreError>;
    /// Stop a consumer's delivery for `seconds`, or resume it now with `None`
    /// (NATS 2.11+). Returns the consumer as it is afterwards.
    async fn set_consumer_pause(
        &self,
        stream: &str,
        name: &str,
        seconds: Option<u64>,
    ) -> Result<ConsumerInfoDto, CoreError>;
    /// Pull up to `batch` messages from a pull consumer WITHOUT acking them, so the
    /// caller can ack/nak/term each via its ACK reply subject. Errors if the named
    /// consumer is not a pull consumer.
    async fn fetch_messages(
        &self,
        stream: &str,
        consumer: &str,
        batch: u32,
    ) -> Result<FetchMessagesResponse, CoreError>;
    /// Read up to `limit` stored messages from `start_seq`, skipping deleted gaps;
    /// the response carries the stream's first/last sequence for pagination.
    async fn get_messages(
        &self,
        stream: &str,
        start_seq: u64,
        limit: u32,
    ) -> Result<GetMessagesResponse, CoreError>;
    /// Delete a single message from a stream by sequence.
    async fn delete_message(&self, stream: &str, seq: u64) -> Result<(), CoreError>;

    // --- Key-Value ---------------------------------------------------------

    /// All KV buckets in the account.
    async fn list_buckets(&self) -> Result<Vec<KvBucketDto>, CoreError>;
    /// The (non-deleted) keys of a KV bucket.
    async fn kv_keys(&self, bucket: &str) -> Result<Vec<String>, CoreError>;
    /// The latest entry for a key, or `None` if it was never written.
    async fn kv_get(&self, bucket: &str, key: &str) -> Result<Option<KvEntryDto>, CoreError>;
    /// Put a value into a key; returns the new revision.
    async fn kv_put(&self, bucket: &str, key: &str, value: Vec<u8>) -> Result<u64, CoreError>;
    /// Delete a key (writes a delete marker).
    async fn kv_delete(&self, bucket: &str, key: &str) -> Result<(), CoreError>;
    /// The revisions the bucket still keeps for a key, newest first.
    async fn kv_history(&self, bucket: &str, key: &str) -> Result<Vec<KvRevisionDto>, CoreError>;
    /// Watch every key of a bucket for changes made from now on. A change
    /// carries only the start of a large value.
    async fn kv_watch(&self, bucket: &str) -> Result<Box<dyn KvWatch>, CoreError>;
    /// Delete a KV bucket and everything in it.
    async fn kv_delete_bucket(&self, bucket: &str) -> Result<(), CoreError>;
    /// Create a KV bucket. `history` `0` -> `1`; `ttl_secs` `None` -> no TTL;
    /// `storage` is `"file"` | `"memory"`.
    async fn kv_create_bucket(
        &self,
        bucket: &str,
        history: u8,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError>;

    // --- Object Store ------------------------------------------------------

    /// All Object-Store buckets in the account.
    async fn list_object_buckets(&self) -> Result<Vec<ObjectBucketDto>, CoreError>;
    /// Info for every (non-deleted) object in a bucket.
    async fn list_objects(&self, bucket: &str) -> Result<Vec<ObjectInfoDto>, CoreError>;
    /// Fetch a small object's bytes (base64-encoded by the adapter); errors if the
    /// object exceeds the preview cap.
    async fn get_object(&self, bucket: &str, name: &str) -> Result<GetObjectResponse, CoreError>;
    /// Delete an object from a bucket.
    async fn delete_object(&self, bucket: &str, name: &str) -> Result<(), CoreError>;
    /// Delete an object bucket and everything in it.
    async fn object_delete_bucket(&self, bucket: &str) -> Result<(), CoreError>;
    /// Create an Object-Store bucket. `ttl_secs` `None` -> no TTL; `storage` is
    /// `"file"` | `"memory"`.
    async fn object_create_bucket(
        &self,
        bucket: &str,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError>;
    /// Upload an object into a bucket; returns its stored info.
    async fn object_put(
        &self,
        bucket: &str,
        name: &str,
        data: Vec<u8>,
    ) -> Result<ObjectInfoDto, CoreError>;

    /// Stream a local file at `path` into an object, uncapped, off the base64
    /// path. `progress(bytes_so_far, total)` is invoked as bytes flow. The
    /// default errors (`Internal`); only the real adapter implements streaming.
    async fn object_put_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<ObjectInfoDto, CoreError> {
        let _ = (bucket, name, path, progress);
        Err(CoreError::coded(
            ErrorCode::Internal,
            "object streaming upload is not supported by this backend".to_owned(),
            false,
        ))
    }

    /// Stream an object's bytes to a local file at `path`, uncapped (no preview
    /// limit). `progress(bytes_so_far, total)` is invoked per chunk. The default
    /// errors (`Internal`); only the real adapter implements streaming.
    async fn object_get_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), CoreError> {
        let _ = (bucket, name, path, progress);
        Err(CoreError::coded(
            ErrorCode::Internal,
            "object streaming download is not supported by this backend".to_owned(),
            false,
        ))
    }
}
