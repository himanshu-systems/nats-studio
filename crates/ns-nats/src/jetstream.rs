//! The JetStream half of the `async-nats` adapter: [`AsyncJetStream`] wraps an
//! `async_nats::jetstream::Context` and implements the `ns_core::JetStreamManager`
//! port, translating our DTOs <-> async-nats `stream::{Config, Info, State}` and a
//! [`PurgeSpec`] into the type-state purge builder. This is the ONLY place the
//! JetStream API is touched (single-import confinement, spine 5.2.6).

use std::fmt::Display;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use async_nats::jetstream::{
    self,
    consumer::{self, AckPolicy, DeliverPolicy, PullConsumer},
    kv::{self, Operation},
    object_store::ObjectInfo,
    stream::{Config, DiscardPolicy, Info, RetentionPolicy, State, StorageType},
};
use async_trait::async_trait;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures::{StreamExt as _, TryStreamExt};
use ns_core::{CoreError, JetStreamManager, KvWatch, PurgeSpec};
use ns_types::{
    ConsumerConfigDto, ConsumerInfoDto, ErrorCode, FetchMessagesResponse, FetchedMessageDto,
    GetMessagesResponse, GetObjectResponse, JsAccountInfoDto, KvBucketDto, KvEntryDto, KvOperation,
    KvRevisionDto, MessageHeader, ObjectBucketDto, ObjectInfoDto, StoredMessageDto,
    StreamConfigDto, StreamDiscard, StreamInfoDto, StreamRetention, StreamStateDto, StreamStorage,
    SubjectCountDto,
};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWriteExt as _, ReadBuf};

/// Largest object we'll pull into memory for a preview/download over IPC.
const MAX_OBJECT_PREVIEW: usize = 4 * 1024 * 1024;

/// A JetStream management handle over a live `async-nats` client.
pub struct AsyncJetStream {
    ctx: jetstream::Context,
}

impl AsyncJetStream {
    /// Build a JetStream context from a live client handle.
    #[must_use]
    pub fn new(client: async_nats::Client) -> Self {
        Self {
            ctx: async_nats::jetstream::new(client),
        }
    }
}

#[async_trait]
impl JetStreamManager for AsyncJetStream {
    async fn account_info(&self) -> Result<JsAccountInfoDto, CoreError> {
        let account = self
            .ctx
            .query_account()
            .await
            .map_err(|e| js_err("account info", &e, ErrorCode::Internal))?;
        Ok(account_dto(&account))
    }

    async fn list_streams(&self) -> Result<Vec<StreamInfoDto>, CoreError> {
        let mut streams = self.ctx.streams();
        let mut out = Vec::new();
        while let Some(info) = streams
            .try_next()
            .await
            .map_err(|e| js_err("list streams", &e, ErrorCode::Internal))?
        {
            out.push(info_to_dto(&info)?);
        }
        // async-nats hands out each page back to front.
        out.sort_by(|a, b| a.config.name.cmp(&b.config.name));
        Ok(out)
    }

    async fn get_stream(&self, name: &str) -> Result<StreamInfoDto, CoreError> {
        let stream = self
            .ctx
            .get_stream(name)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        info_to_dto(stream.cached_info())
    }

    async fn create_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError> {
        let stream = self
            .ctx
            .create_stream(dto_to_config(config))
            .await
            .map_err(|e| js_err("create stream", &e, ErrorCode::Internal))?;
        info_to_dto(stream.cached_info())
    }

    async fn update_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError> {
        // Read-modify-write: a config built from the DTO alone would reset every
        // setting the DTO does not model (sources, mirror, deny_delete, ...).
        let mut stream = self
            .ctx
            .get_stream(&config.name)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        let current = stream
            .info()
            .await
            .map_err(|e| js_err("stream info", &e, ErrorCode::StreamNotFound))?
            .config
            .clone();
        let info = self
            .ctx
            .update_stream(&overlay_stream(current, config))
            .await
            .map_err(|e| js_err("update stream", &e, ErrorCode::Internal))?;
        info_to_dto(&info)
    }

    async fn delete_stream(&self, name: &str) -> Result<(), CoreError> {
        self.ctx
            .delete_stream(name)
            .await
            .map_err(|e| js_err("delete stream", &e, ErrorCode::StreamNotFound))?;
        Ok(())
    }

    async fn purge_stream(&self, name: &str, spec: PurgeSpec) -> Result<u64, CoreError> {
        let stream = self
            .ctx
            .get_stream(name)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;

        // `keep` and `up_to_seq` are mutually exclusive in the type-state builder;
        // prefer `keep`, then `up_to_seq`, else purge all. `filter` applies to any.
        let base = stream.purge();
        let response = match (spec.keep, spec.up_to_seq) {
            (Some(keep), _) => {
                let p = base.keep(keep);
                match spec.filter {
                    Some(f) => p.filter(f).await,
                    None => p.await,
                }
            }
            (None, Some(seq)) => {
                let p = base.sequence(seq);
                match spec.filter {
                    Some(f) => p.filter(f).await,
                    None => p.await,
                }
            }
            (None, None) => match spec.filter {
                Some(f) => base.filter(f).await,
                None => base.await,
            },
        }
        .map_err(|e| js_err("purge stream", &e, ErrorCode::Internal))?;
        Ok(response.purged)
    }

    async fn stream_subjects(
        &self,
        stream: &str,
        filter: &str,
        limit: usize,
    ) -> Result<(Vec<SubjectCountDto>, bool), CoreError> {
        let s = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        let mut pages = s
            .info_with_subjects(filter)
            .await
            .map_err(|e| js_err("stream subjects", &e, ErrorCode::Internal))?;
        let mut out = Vec::new();
        let mut truncated = false;
        while let Some(item) = pages.next().await {
            let (subject, messages) =
                item.map_err(|e| js_err("stream subjects", &e, ErrorCode::Internal))?;
            if out.len() == limit {
                truncated = true;
                break;
            }
            out.push(SubjectCountDto {
                subject,
                messages: messages as u64,
            });
        }
        out.sort_by(|a, b| b.messages.cmp(&a.messages).then(a.subject.cmp(&b.subject)));
        Ok((out, truncated))
    }

    async fn list_consumers(&self, stream: &str) -> Result<Vec<ConsumerInfoDto>, CoreError> {
        let stream = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        let mut consumers = stream.consumers();
        let mut out = Vec::new();
        while let Some(info) = consumers
            .try_next()
            .await
            .map_err(|e| js_err("list consumers", &e, ErrorCode::Internal))?
        {
            out.push(consumer_to_dto(&info));
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    async fn create_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let stream_h = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        // `create_consumer` returns the server's info already cached on the handle.
        let dto = match config
            .deliver_subject
            .clone()
            .filter(|s| !s.trim().is_empty())
        {
            Some(deliver_subject) => {
                let consumer = stream_h
                    .create_consumer(dto_to_push_config(config, deliver_subject)?)
                    .await
                    .map_err(|e| js_err("create consumer", &e, ErrorCode::Internal))?;
                consumer_to_dto(consumer.cached_info())
            }
            None => {
                let consumer = stream_h
                    .create_consumer(dto_to_pull_config(config)?)
                    .await
                    .map_err(|e| js_err("create consumer", &e, ErrorCode::Internal))?;
                consumer_to_dto(consumer.cached_info())
            }
        };
        Ok(dto)
    }

    async fn update_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let stream_h = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        let current = stream_h
            .consumer_info(&config.durable_name)
            .await
            .map_err(|e| js_err("consumer info", &e, ErrorCode::StreamNotFound))?
            .config;
        // `update_consumer` uses action=update, so the server refuses to create
        // a consumer that does not exist.
        let consumer = stream_h
            .update_consumer(overlay_consumer(current, config))
            .await
            .map_err(|e| js_err("update consumer", &e, ErrorCode::Internal))?;
        Ok(consumer_to_dto(consumer.cached_info()))
    }

    async fn delete_consumer(&self, stream: &str, name: &str) -> Result<(), CoreError> {
        let stream = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        stream
            .delete_consumer(name)
            .await
            .map_err(|e| js_err("delete consumer", &e, ErrorCode::ConsumerNotFound))?;
        Ok(())
    }

    async fn set_consumer_pause(
        &self,
        stream: &str,
        name: &str,
        seconds: Option<u64>,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let stream = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        match seconds {
            Some(seconds) => {
                // The server takes a point in time, so this relies on the
                // computer's clock being roughly right.
                let until = OffsetDateTime::now_utc() + Duration::from_secs(seconds);
                let response = stream.pause_consumer(name, until).await.map_err(|e| {
                    // An older server doesn't answer the request at all,
                    // which on its own reads as a bare timeout.
                    let mut reason = e.to_string();
                    if !self.ctx.client().is_server_compatible(2, 11, 0) {
                        reason.push_str(" (pausing needs NATS server 2.11 or later)");
                    }
                    js_err("pause consumer", &reason, ErrorCode::Internal)
                })?;
                if !response.paused {
                    return Err(js_err(
                        "pause consumer",
                        &"the server did not pause it. Check this computer's clock",
                        ErrorCode::InvalidArgument,
                    ));
                }
            }
            None => {
                stream
                    .resume_consumer(name)
                    .await
                    .map_err(|e| js_err("resume consumer", &e, ErrorCode::Internal))?;
            }
        }
        let info = stream
            .consumer_info(name)
            .await
            .map_err(|e| js_err("consumer info", &e, ErrorCode::ConsumerNotFound))?;
        Ok(consumer_to_dto(&info))
    }

    async fn fetch_messages(
        &self,
        stream: &str,
        consumer: &str,
        batch: u32,
    ) -> Result<FetchMessagesResponse, CoreError> {
        let stream_h = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        // Bind as a PULL consumer; a push consumer's config fails the pull cast.
        let consumer: PullConsumer = stream_h
            .get_consumer(consumer)
            .await
            .map_err(|e| js_err("not a pull consumer", &e, ErrorCode::ConsumerNotFound))?;
        // `expires` bounds the wait so we return promptly with whatever is
        // available (fewer than `batch`); messages are left pending / un-acked.
        let cap = (batch as usize).clamp(1, 100);
        // A consumer that asks for no acks has nothing to answer to.
        let acks = !matches!(consumer.cached_info().config.ack_policy, AckPolicy::None);
        let mut msgs = consumer
            .batch()
            .max_messages(cap)
            .expires(Duration::from_secs(2))
            .messages()
            .await
            .map_err(|e| js_err("fetch messages", &e, ErrorCode::Internal))?;
        let mut out = Vec::new();
        let mut stopped_reason = None;
        while let Some(item) = msgs.next().await {
            match item {
                Ok(msg) => {
                    let mut dto = fetched_to_dto(&msg);
                    if !acks {
                        dto.ack_subject.clear();
                    }
                    out.push(dto);
                }
                // A status from the server (409 max ack pending, leadership
                // change, ...) ends the batch: report it instead of dropping it.
                Err(e) => {
                    stopped_reason = Some(e.to_string());
                    break;
                }
            }
        }
        Ok(FetchMessagesResponse {
            messages: out,
            stopped_reason,
        })
    }

    async fn get_messages(
        &self,
        stream: &str,
        start_seq: u64,
        limit: u32,
    ) -> Result<GetMessagesResponse, CoreError> {
        let s = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        let state = s
            .get_info()
            .await
            .map_err(|e| js_err("stream info", &e, ErrorCode::Internal))?
            .state;
        let (first, last) = (state.first_sequence, state.last_sequence);
        let cap = (limit as usize).min(200);
        let mut messages = Vec::new();
        let mut seq = start_seq.max(first);
        while seq <= last && messages.len() < cap {
            // "First message at or after `seq` on any subject": the server skips
            // deleted ranges itself. Fetching sequence by sequence took one round
            // trip per gap, so a work-queue stream with consumed messages in the
            // middle (or a limits stream with interior deletes) looked empty.
            match s.get_first_raw_message_by_subject(">", seq).await {
                Ok(msg) => {
                    let next = msg.sequence + 1;
                    messages.push(stored_to_dto(&msg));
                    seq = next;
                }
                Err(e) if is_no_message(&e) => break,
                Err(e) => return Err(js_err("get message", &e, ErrorCode::Internal)),
            }
        }
        Ok(GetMessagesResponse {
            messages,
            first_seq: first,
            last_seq: last,
        })
    }

    async fn delete_message(&self, stream: &str, seq: u64) -> Result<(), CoreError> {
        let s = self
            .ctx
            .get_stream(stream)
            .await
            .map_err(|e| js_err("get stream", &e, ErrorCode::StreamNotFound))?;
        s.delete_message(seq)
            .await
            .map_err(|e| js_err("delete message", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn list_buckets(&self) -> Result<Vec<KvBucketDto>, CoreError> {
        // KV buckets are streams named `KV_<bucket>`; list streams and strip.
        let mut streams = self.ctx.streams();
        let mut out = Vec::new();
        while let Some(info) = streams
            .try_next()
            .await
            .map_err(|e| js_err("list buckets", &e, ErrorCode::Internal))?
        {
            if let Some(bucket) = info.config.name.strip_prefix("KV_") {
                out.push(bucket_to_dto(bucket, &info));
            }
        }
        out.sort_by(|a, b| a.bucket.cmp(&b.bucket));
        Ok(out)
    }

    async fn kv_keys(&self, bucket: &str) -> Result<Vec<String>, CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        let mut keys = store
            .keys()
            .await
            .map_err(|e| js_err("list keys", &e, ErrorCode::Internal))?
            .try_collect::<Vec<String>>()
            .await
            .map_err(|e| js_err("list keys", &e, ErrorCode::Internal))?;
        // The server's order is by last write: a list of them would reshuffle.
        keys.sort_unstable();
        Ok(keys)
    }

    async fn kv_get(&self, bucket: &str, key: &str) -> Result<Option<KvEntryDto>, CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        // `entry` (not `get`) so we can surface delete/purge markers + revision.
        let entry = store
            .entry(key)
            .await
            .map_err(|e| js_err("kv get", &e, ErrorCode::Internal))?;
        Ok(entry.map(|e| entry_to_dto(&e)))
    }

    async fn kv_put(&self, bucket: &str, key: &str, value: Vec<u8>) -> Result<u64, CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        store
            .put(key, value.into())
            .await
            .map_err(|e| js_err("kv put", &e, ErrorCode::Internal))
    }

    async fn kv_delete(&self, bucket: &str, key: &str) -> Result<(), CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        store
            .delete(key)
            .await
            .map_err(|e| js_err("kv delete", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn kv_history(&self, bucket: &str, key: &str) -> Result<Vec<KvRevisionDto>, CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        let entries: Vec<kv::Entry> = store
            .history(key)
            .await
            .map_err(|e| js_err("kv history", &e, ErrorCode::Internal))?
            .try_collect()
            .await
            .map_err(|e| js_err("kv history", &e, ErrorCode::Internal))?;
        // The server sends oldest first.
        Ok(entries
            .iter()
            .rev()
            .map(|e| revision_to_dto(e, usize::MAX))
            .collect())
    }

    async fn kv_watch(&self, bucket: &str) -> Result<Box<dyn KvWatch>, CoreError> {
        let store = self
            .ctx
            .get_key_value(bucket)
            .await
            .map_err(|e| js_err("open bucket", &e, ErrorCode::StreamNotFound))?;
        let watch = store
            .watch_all()
            .await
            .map_err(|e| js_err("kv watch", &e, ErrorCode::Internal))?;
        Ok(Box::new(AsyncKvWatch {
            inner: Box::pin(watch),
        }))
    }

    async fn kv_delete_bucket(&self, bucket: &str) -> Result<(), CoreError> {
        self.ctx
            .delete_key_value(bucket)
            .await
            .map_err(|e| js_err("delete bucket", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn kv_create_bucket(
        &self,
        bucket: &str,
        history: u8,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError> {
        self.ctx
            .create_key_value(kv::Config {
                bucket: bucket.to_owned(),
                // 0 history is rejected by the server; a bucket keeps >= 1 revision.
                history: if history == 0 { 1 } else { history as i64 },
                max_age: ttl_secs.map(Duration::from_secs).unwrap_or(Duration::ZERO),
                storage: storage_type(storage),
                num_replicas: 1,
                ..Default::default()
            })
            .await
            .map_err(|e| js_err("create kv bucket", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn list_object_buckets(&self) -> Result<Vec<ObjectBucketDto>, CoreError> {
        // Object buckets are streams named `OBJ_<bucket>`; list streams and strip.
        let mut streams = self.ctx.streams();
        let mut out = Vec::new();
        while let Some(info) = streams
            .try_next()
            .await
            .map_err(|e| js_err("list object buckets", &e, ErrorCode::Internal))?
        {
            if let Some(bucket) = info.config.name.strip_prefix("OBJ_") {
                // ponytail: `objects`/`size` are the backing stream's message/byte
                // totals (meta + chunks), a rough proxy — an exact object count
                // needs a per-bucket list(). Fine for a summary picker.
                out.push(ObjectBucketDto {
                    bucket: bucket.to_owned(),
                    objects: info.state.messages,
                    size: info.state.bytes,
                });
            }
        }
        out.sort_by(|a, b| a.bucket.cmp(&b.bucket));
        Ok(out)
    }

    async fn list_objects(&self, bucket: &str) -> Result<Vec<ObjectInfoDto>, CoreError> {
        // Not the client's `list()`: it drops each entry's message time, which
        // is the only date Go clients (the `nats` CLI among them) record.
        let stream = self
            .ctx
            .get_stream(format!("OBJ_{bucket}"))
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        let consumer = stream
            .create_consumer(consumer::push::OrderedConfig {
                deliver_subject: self.ctx.client().new_inbox(),
                filter_subject: format!("$O.{bucket}.M.>"),
                ..Default::default()
            })
            .await
            .map_err(|e| js_err("list objects", &e, ErrorCode::Internal))?;
        let mut out = Vec::new();
        if consumer.cached_info().num_pending > 0 {
            let mut entries = consumer
                .messages()
                .await
                .map_err(|e| js_err("list objects", &e, ErrorCode::Internal))?;
            while let Some(message) = entries
                .try_next()
                .await
                .map_err(|e| js_err("list objects", &e, ErrorCode::Internal))?
            {
                let meta = message.info().map_err(|e| {
                    CoreError::coded(ErrorCode::Internal, format!("list objects: {e}"), false)
                })?;
                let mut info: ObjectInfo =
                    serde_json::from_slice(&message.payload).map_err(|e| {
                        CoreError::coded(ErrorCode::Internal, format!("list objects: {e}"), false)
                    })?;
                if !info.deleted {
                    // Year 1 is Go's zero time, not a date.
                    if info.modified.is_none_or(|t| t.year() <= 1) {
                        info.modified = Some(meta.published);
                    }
                    out.push(object_to_dto(&info));
                }
                if meta.pending == 0 {
                    break;
                }
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    async fn get_object(&self, bucket: &str, name: &str) -> Result<GetObjectResponse, CoreError> {
        let store = self
            .ctx
            .get_object_store(bucket)
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        // `get` resolves the object's info (and rejects deleted objects) before any
        // bytes stream, so we can cap on `info.size` without downloading first.
        let mut object = store
            .get(name)
            .await
            .map_err(|e| js_err("get object", &e, ErrorCode::StreamNotFound))?;
        if object.info.size > MAX_OBJECT_PREVIEW {
            return Err(CoreError::coded(
                ErrorCode::InvalidArgument,
                format!(
                    "object '{name}' is {} bytes; too large to preview (max {MAX_OBJECT_PREVIEW})",
                    object.info.size
                ),
                false,
            ));
        }
        let out_name = object.info.name.clone();
        let mut bytes = Vec::with_capacity(object.info.size);
        object
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| js_err("read object", &e, ErrorCode::Internal))?;
        Ok(GetObjectResponse {
            name: out_name,
            size: bytes.len() as u64,
            data_base64: BASE64.encode(&bytes),
        })
    }

    async fn delete_object(&self, bucket: &str, name: &str) -> Result<(), CoreError> {
        let store = self
            .ctx
            .get_object_store(bucket)
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        store
            .delete(name)
            .await
            .map_err(|e| js_err("delete object", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn object_delete_bucket(&self, bucket: &str) -> Result<(), CoreError> {
        self.ctx
            .delete_object_store(bucket)
            .await
            .map_err(|e| js_err("delete object bucket", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn object_create_bucket(
        &self,
        bucket: &str,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError> {
        self.ctx
            .create_object_store(jetstream::object_store::Config {
                bucket: bucket.to_owned(),
                max_age: ttl_secs.map(Duration::from_secs).unwrap_or(Duration::ZERO),
                storage: storage_type(storage),
                num_replicas: 1,
                ..Default::default()
            })
            .await
            .map_err(|e| js_err("create object bucket", &e, ErrorCode::Internal))?;
        Ok(())
    }

    async fn object_put(
        &self,
        bucket: &str,
        name: &str,
        data: Vec<u8>,
    ) -> Result<ObjectInfoDto, CoreError> {
        let store = self
            .ctx
            .get_object_store(bucket)
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        // `put` reads from an `AsyncRead`; a `&[u8]` slice is one over the bytes.
        let mut slice: &[u8] = &data;
        let info = store
            .put(name, &mut slice)
            .await
            .map_err(|e| js_err("put object", &e, ErrorCode::Internal))?;
        Ok(object_to_dto(&info))
    }

    async fn object_put_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<ObjectInfoDto, CoreError> {
        let store = self
            .ctx
            .get_object_store(bucket)
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        let file = tokio::fs::File::open(path).await.map_err(|e| {
            CoreError::coded(ErrorCode::Io, format!("open source file: {e}"), false)
        })?;
        // Total from metadata so the bar has a denominator; 0 if unknown.
        let total = file.metadata().await.map(|m| m.len()).unwrap_or(0);
        // `put` drains an AsyncRead; the wrapper tallies bytes for progress.
        let mut reader = ProgressReader {
            inner: file,
            read: 0,
            reported: 0,
            total,
            progress,
        };
        let info = store
            .put(name, &mut reader)
            .await
            .map_err(|e| js_err("put object", &e, ErrorCode::Internal))?;
        // Final tick: the throttle may have skipped the last partial MiB.
        progress(info.size as u64, info.size as u64);
        Ok(object_to_dto(&info))
    }

    async fn object_get_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), CoreError> {
        let store = self
            .ctx
            .get_object_store(bucket)
            .await
            .map_err(|e| js_err("open object bucket", &e, ErrorCode::StreamNotFound))?;
        // `get` resolves info (and rejects deleted objects) before bytes stream;
        // unlike the preview path, we do NOT cap on `info.size` here.
        let mut object = store
            .get(name)
            .await
            .map_err(|e| js_err("get object", &e, ErrorCode::ObjectNotFound))?;
        let total = object.info.size as u64;
        let mut file = tokio::fs::File::create(path).await.map_err(|e| {
            CoreError::coded(ErrorCode::Io, format!("create dest file: {e}"), false)
        })?;
        let mut buf = vec![0u8; 256 * 1024];
        let mut written: u64 = 0;
        loop {
            let n = object
                .read(&mut buf)
                .await
                .map_err(|e| js_err("read object", &e, ErrorCode::Internal))?;
            if n == 0 {
                break;
            }
            file.write_all(&buf[..n]).await.map_err(|e| {
                CoreError::coded(ErrorCode::Io, format!("write dest file: {e}"), false)
            })?;
            written += n as u64;
            progress(written, total);
        }
        file.flush()
            .await
            .map_err(|e| CoreError::coded(ErrorCode::Io, format!("flush dest file: {e}"), false))?;
        // Terminal tick (also the only tick for a 0-byte object).
        progress(written, total);
        Ok(())
    }
}

/// Wraps an `AsyncRead`, tallying bytes read and reporting cumulative progress
/// as they flow. Reporting is throttled to ~every 1 MiB so a GB upload doesn't
/// flood the IPC channel; `object_put_file` fires a final exact tick at the end.
struct ProgressReader<'a, R> {
    inner: R,
    read: u64,
    reported: u64,
    total: u64,
    progress: &'a (dyn Fn(u64, u64) + Send + Sync),
}

impl<R: AsyncRead + Unpin> AsyncRead for ProgressReader<'_, R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let res = Pin::new(&mut self.inner).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = &res {
            let n = (buf.filled().len() - before) as u64;
            if n > 0 {
                self.read += n;
                // ponytail: throttle to ~1 MiB granularity; drop the constant if
                // per-chunk progress is ever wanted.
                if self.read - self.reported >= 1024 * 1024 {
                    self.reported = self.read;
                    (self.progress)(self.read, self.total);
                }
            }
        }
        res
    }
}

/// Map a wire storage tag to async-nats `StorageType`; anything but `"memory"`
/// (incl. the empty string) is the durable `File` default.
fn storage_type(s: &str) -> StorageType {
    match s {
        "memory" => StorageType::Memory,
        _ => StorageType::File,
    }
}

fn object_to_dto(info: &ObjectInfo) -> ObjectInfoDto {
    ObjectInfoDto {
        name: info.name.clone(),
        size: info.size as u64,
        digest: info.digest.clone(),
        modified_rfc3339: info
            .modified
            .and_then(|t| t.format(&Rfc3339).ok())
            .unwrap_or_default(),
        deleted: info.deleted,
    }
}

fn bucket_to_dto(bucket: &str, info: &Info) -> KvBucketDto {
    KvBucketDto {
        bucket: bucket.to_owned(),
        values: info.state.messages,
        history: info
            .config
            .max_messages_per_subject
            .clamp(0, u8::MAX as i64) as u8,
        ttl_seconds: info.config.max_age.as_secs(),
        bytes: info.state.bytes,
    }
}

fn entry_to_dto(entry: &kv::Entry) -> KvEntryDto {
    KvEntryDto {
        key: entry.key.clone(),
        value_base64: BASE64.encode(&entry.value),
        revision: entry.revision,
        is_deleted: matches!(entry.operation, Operation::Delete | Operation::Purge),
    }
}

fn stored_to_dto(msg: &jetstream::message::StreamMessage) -> StoredMessageDto {
    let headers = msg
        .headers
        .iter()
        .flat_map(|(name, values)| {
            values.iter().map(move |v| MessageHeader {
                name: name.to_string(),
                value: v.to_string(),
            })
        })
        .collect();
    StoredMessageDto {
        seq: msg.sequence,
        subject: msg.subject.to_string(),
        time_rfc3339: msg.time.format(&Rfc3339).unwrap_or_default(),
        payload_base64: BASE64.encode(&msg.payload),
        size: msg.payload.len() as u64,
        headers,
    }
}

fn fetched_to_dto(msg: &jetstream::Message) -> FetchedMessageDto {
    // `info()` parses the `$JS.ACK` reply subject; a fetched message always has
    // one, but degrade to zeros rather than drop the message if it's missing.
    let info = msg.info().ok();
    let headers = msg
        .headers
        .as_ref()
        .map(|h| {
            h.iter()
                .flat_map(|(name, values)| {
                    values.iter().map(move |v| MessageHeader {
                        name: name.to_string(),
                        value: v.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    FetchedMessageDto {
        stream_seq: info.as_ref().map_or(0, |i| i.stream_sequence),
        num_delivered: info.as_ref().map_or(0, |i| i.delivered.max(0) as u64),
        subject: msg.subject.to_string(),
        payload_base64: BASE64.encode(&msg.payload),
        size: msg.payload.len() as u64,
        ack_subject: msg
            .reply
            .as_ref()
            .map(ToString::to_string)
            .unwrap_or_default(),
        headers,
    }
}

/// Adapts `kv::Watch` to the `ns_core::KvWatch` port.
struct AsyncKvWatch {
    inner: Pin<Box<kv::Watch>>,
}

#[async_trait]
impl KvWatch for AsyncKvWatch {
    async fn next(&mut self) -> Option<Result<KvRevisionDto, CoreError>> {
        let entry = self.inner.next().await?;
        Some(match entry {
            Ok(e) => Ok(revision_to_dto(&e, WATCH_VALUE_BYTES)),
            Err(e) => Err(js_err("kv watch", &e, ErrorCode::Internal)),
        })
    }
}

/// How much of a value a watch reports: enough for a feed to show, so a busy
/// bucket of large values doesn't flood the window.
const WATCH_VALUE_BYTES: usize = 4096;

/// The first `max` bytes at most, cut between characters when it is text.
fn head(value: &[u8], max: usize) -> &[u8] {
    if value.len() <= max {
        return value;
    }
    let cut = &value[..max];
    match std::str::from_utf8(cut) {
        // Only the last character was cut through.
        Err(e) if e.error_len().is_none() => &cut[..e.valid_up_to()],
        _ => cut,
    }
}

fn revision_to_dto(entry: &kv::Entry, max_value: usize) -> KvRevisionDto {
    let (operation, value): (KvOperation, &[u8]) = match entry.operation {
        Operation::Put => (KvOperation::Put, head(&entry.value, max_value)),
        Operation::Delete => (KvOperation::Delete, &[]),
        Operation::Purge => (KvOperation::Purge, &[]),
    };
    KvRevisionDto {
        key: entry.key.clone(),
        value_base64: BASE64.encode(value),
        revision: entry.revision,
        operation,
        created: entry.created.format(&Rfc3339).unwrap_or_default(),
    }
}

fn consumer_to_dto(info: &consumer::Info) -> ConsumerInfoDto {
    let filter = info.config.filter_subject.trim();
    ConsumerInfoDto {
        name: info.name.clone(),
        stream_name: info.stream_name.clone(),
        durable_name: info.config.durable_name.clone(),
        is_pull: info.config.deliver_subject.is_none(),
        deliver_subject: info.config.deliver_subject.clone(),
        deliver_policy: deliver_policy_str(&info.config.deliver_policy).to_owned(),
        ack_policy: ack_policy_str(&info.config.ack_policy).to_owned(),
        filter_subject: (!filter.is_empty()).then(|| filter.to_owned()),
        filter_subjects: if info.config.filter_subjects.is_empty() {
            (!filter.is_empty())
                .then(|| filter.to_owned())
                .into_iter()
                .collect()
        } else {
            info.config.filter_subjects.clone()
        },
        paused: info.paused,
        pause_remaining_seconds: info
            .pause_remaining
            .filter(|_| info.paused)
            .map(|left| left.as_secs()),
        num_pending: info.num_pending,
        num_ack_pending: info.num_ack_pending as u64,
        num_redelivered: info.num_redelivered as u64,
        num_waiting: info.num_waiting as u64,
        ack_floor_stream_seq: info.ack_floor.stream_sequence,
        delivered_stream_seq: info.delivered.stream_sequence,
        deliver_group: info.config.deliver_group.clone(),
        max_deliver: u64::try_from(info.config.max_deliver)
            .ok()
            .filter(|v| *v > 0),
        ack_wait_seconds: (!info.config.ack_wait.is_zero())
            .then_some(info.config.ack_wait.as_secs()),
        max_ack_pending: u64::try_from(info.config.max_ack_pending)
            .ok()
            .filter(|v| *v > 0),
        opt_start_seq: match info.config.deliver_policy {
            DeliverPolicy::ByStartSequence { start_sequence } => Some(start_sequence),
            _ => None,
        },
        opt_start_time: match info.config.deliver_policy {
            DeliverPolicy::ByStartTime { start_time } => start_time.format(&Rfc3339).ok(),
            _ => None,
        },
    }
}

/// Overlay the DTO's mutable consumer fields onto the live config. Immutable
/// ones (policies, start position, pull vs push) are left alone: the service
/// has already rejected any attempt to change them.
fn overlay_consumer(mut cfg: consumer::Config, dto: ConsumerConfigDto) -> consumer::Config {
    // A consumer filtering on several subjects keeps them; the single-filter
    // field cannot express that set, and setting both is a server error.
    if cfg.filter_subjects.is_empty() {
        cfg.filter_subject = dto.filter_subject.unwrap_or_default();
    }
    cfg.max_deliver = dto.max_deliver.map_or(-1, |v| v as i64);
    cfg.ack_wait = dto
        .ack_wait_seconds
        .filter(|s| *s > 0)
        .map(Duration::from_secs)
        .unwrap_or_default();
    cfg.max_ack_pending = dto.max_ack_pending.map_or(0, |v| v as i64);
    if cfg.deliver_subject.is_some() {
        if let Some(subject) = dto.deliver_subject.filter(|s| !s.trim().is_empty()) {
            cfg.deliver_subject = Some(subject);
        }
        cfg.deliver_group = dto.deliver_group.filter(|g| !g.trim().is_empty());
    }
    cfg
}

/// Ack + deliver policy, shared between pull and push config builders. Unknown
/// policy tags fall back to the safe defaults (`explicit` ack, `all` deliver).
///
/// `byStartSequence` / `byStartTime` are how JetStream replays history: they
/// point a (durable or ephemeral) consumer's delivery cursor at a specific
/// stream sequence or timestamp instead of the beginning/end/latest-per-subject
/// shortcuts, so it walks forward from there like it's live traffic.
fn map_policies(dto: &ConsumerConfigDto) -> Result<(AckPolicy, DeliverPolicy), CoreError> {
    let ack_policy = match dto.ack_policy.as_str() {
        "none" => AckPolicy::None,
        "all" => AckPolicy::All,
        _ => AckPolicy::Explicit,
    };
    let deliver_policy = match dto.deliver_policy.as_str() {
        "last" => DeliverPolicy::Last,
        "new" => DeliverPolicy::New,
        "lastPerSubject" => DeliverPolicy::LastPerSubject,
        "byStartSequence" => DeliverPolicy::ByStartSequence {
            start_sequence: dto.opt_start_seq.unwrap_or(1),
        },
        "byStartTime" => {
            let raw = dto.opt_start_time.clone().unwrap_or_default();
            let start_time = OffsetDateTime::parse(&raw, &Rfc3339).map_err(|e| {
                CoreError::coded(
                    ErrorCode::InvalidArgument,
                    format!("optStartTime \"{raw}\" is not a valid RFC 3339 timestamp: {e}"),
                    false,
                )
            })?;
            DeliverPolicy::ByStartTime { start_time }
        }
        _ => DeliverPolicy::All,
    };
    Ok((ack_policy, deliver_policy))
}

/// Build a durable pull consumer config from the DTO — fetched on demand from
/// Consumer Lab. `maxDeliver` `None` -> `-1` (unlimited), matching the stream
/// limits convention.
fn dto_to_pull_config(dto: ConsumerConfigDto) -> Result<consumer::pull::Config, CoreError> {
    let (ack_policy, deliver_policy) = map_policies(&dto)?;
    Ok(consumer::pull::Config {
        durable_name: Some(dto.durable_name),
        filter_subject: dto.filter_subject.unwrap_or_default(),
        ack_policy,
        deliver_policy,
        max_deliver: dto.max_deliver.map_or(-1, |v| v as i64),
        ack_wait: dto
            .ack_wait_seconds
            .filter(|s| *s > 0)
            .map(Duration::from_secs)
            .unwrap_or_default(),
        // 0 is omitted on the wire, so the server applies its default (1000).
        max_ack_pending: dto.max_ack_pending.map_or(0, |v| v as i64),
        ..Default::default()
    })
}

/// Build a durable push consumer config from the DTO — the server delivers
/// messages to `deliver_subject` as they arrive (watch it with Live Tail),
/// instead of the client pulling batches on demand.
fn dto_to_push_config(
    dto: ConsumerConfigDto,
    deliver_subject: String,
) -> Result<consumer::push::Config, CoreError> {
    let (ack_policy, deliver_policy) = map_policies(&dto)?;
    Ok(consumer::push::Config {
        deliver_subject,
        deliver_group: dto.deliver_group,
        durable_name: Some(dto.durable_name),
        filter_subject: dto.filter_subject.unwrap_or_default(),
        ack_policy,
        deliver_policy,
        max_deliver: dto.max_deliver.map_or(-1, |v| v as i64),
        ack_wait: dto
            .ack_wait_seconds
            .filter(|s| *s > 0)
            .map(Duration::from_secs)
            .unwrap_or_default(),
        // 0 is omitted on the wire, so the server applies its default (1000).
        max_ack_pending: dto.max_ack_pending.map_or(0, |v| v as i64),
        ..Default::default()
    })
}

fn deliver_policy_str(p: &DeliverPolicy) -> &'static str {
    match p {
        DeliverPolicy::All => "all",
        DeliverPolicy::Last => "last",
        DeliverPolicy::New => "new",
        DeliverPolicy::ByStartSequence { .. } => "byStartSequence",
        DeliverPolicy::ByStartTime { .. } => "byStartTime",
        DeliverPolicy::LastPerSubject => "lastPerSubject",
    }
}

fn ack_policy_str(p: &AckPolicy) -> &'static str {
    match p {
        AckPolicy::None => "none",
        AckPolicy::All => "all",
        AckPolicy::Explicit => "explicit",
        // e.g. `FlowControl` under the `server_2_14` feature.
        _ => "unknown",
    }
}

/// Map an async-nats JetStream error (any `Display`) to a `CoreError`, sniffing
/// the message for a more specific `ErrorCode` than the caller's fallback.
/// `$JS.API.INFO` -> DTO. async-nats already maps negative ("unlimited")
/// limits to `None`; `level` is 0 when the server doesn't report one (< 2.11).
fn account_dto(a: &jetstream::account::Account) -> JsAccountInfoDto {
    let to_u64 = |v: Option<i64>| v.and_then(|n| u64::try_from(n).ok());
    let to_u32 = |v: Option<i64>| v.and_then(|n| u32::try_from(n).ok());
    JsAccountInfoDto {
        api_level: u32::try_from(a.requests.level).unwrap_or(u32::MAX),
        domain: a.domain.clone().filter(|d| !d.is_empty()),
        memory: a.memory,
        storage: a.storage,
        streams: u32::try_from(a.streams).unwrap_or(u32::MAX),
        consumers: u32::try_from(a.consumers).unwrap_or(u32::MAX),
        max_memory: to_u64(a.limits.max_memory),
        max_storage: to_u64(a.limits.max_storage),
        max_streams: to_u32(a.limits.max_streams),
        max_consumers: to_u32(a.limits.max_consumers),
        api_total: a.requests.total,
        api_errors: a.requests.errors,
    }
}

/// The server's "no message at or after this sequence" reply (JS error 10037).
fn is_no_message(e: &jetstream::stream::RawMessageError) -> bool {
    use jetstream::stream::RawMessageErrorKind as K;
    match e.kind() {
        K::NoMessageFound => true,
        K::JetStream(inner) => inner.error_code() == jetstream::ErrorCode::NO_MESSAGE_FOUND,
        _ => false,
    }
}

fn js_err(context: &str, err: &impl Display, fallback: ErrorCode) -> CoreError {
    let message = err.to_string();
    let lower = message.to_lowercase();
    let code = if lower.contains("not found") {
        ErrorCode::StreamNotFound
    } else if lower.contains("no responders")
        || lower.contains("not enabled")
        || lower.contains("jetstream is disabled")
    {
        ErrorCode::JetstreamNotEnabled
    } else {
        fallback
    };
    CoreError::coded(code, format!("{context}: {message}"), false)
}

fn info_to_dto(info: &Info) -> Result<StreamInfoDto, CoreError> {
    let created_rfc3339 = info.created.format(&Rfc3339).map_err(|e| {
        CoreError::coded(
            ErrorCode::Internal,
            format!("format stream created timestamp: {e}"),
            false,
        )
    })?;
    Ok(StreamInfoDto {
        config: config_to_dto(&info.config),
        state: state_to_dto(&info.state),
        created_rfc3339,
        cluster: info.cluster.as_ref().and_then(|c| c.name.clone()),
    })
}

fn config_to_dto(c: &Config) -> StreamConfigDto {
    StreamConfigDto {
        name: c.name.clone(),
        subjects: c.subjects.clone(),
        retention: match c.retention {
            RetentionPolicy::Limits => StreamRetention::Limits,
            RetentionPolicy::Interest => StreamRetention::Interest,
            RetentionPolicy::WorkQueue => StreamRetention::WorkQueue,
        },
        storage: match c.storage {
            StorageType::File => StreamStorage::File,
            StorageType::Memory => StreamStorage::Memory,
        },
        discard: match c.discard {
            DiscardPolicy::Old => StreamDiscard::Old,
            DiscardPolicy::New => StreamDiscard::New,
        },
        max_messages: pos_i64(c.max_messages),
        max_bytes: pos_i64(c.max_bytes),
        max_age_ms: dur_ms(c.max_age),
        max_message_size: pos_i32(c.max_message_size),
        num_replicas: c.num_replicas as u64,
        duplicate_window_ms: dur_ms(c.duplicate_window),
        description: c.description.clone(),
    }
}

fn dto_to_config(dto: StreamConfigDto) -> Config {
    Config {
        name: dto.name,
        subjects: dto.subjects,
        retention: match dto.retention {
            StreamRetention::Limits => RetentionPolicy::Limits,
            StreamRetention::Interest => RetentionPolicy::Interest,
            StreamRetention::WorkQueue => RetentionPolicy::WorkQueue,
        },
        storage: match dto.storage {
            StreamStorage::File => StorageType::File,
            StreamStorage::Memory => StorageType::Memory,
        },
        discard: match dto.discard {
            StreamDiscard::Old => DiscardPolicy::Old,
            StreamDiscard::New => DiscardPolicy::New,
        },
        // `-1` = unlimited on the wire; `None` in the DTO means the same.
        max_messages: dto.max_messages.map_or(-1, |v| v as i64),
        max_bytes: dto.max_bytes.map_or(-1, |v| v as i64),
        max_age: dto
            .max_age_ms
            .map(Duration::from_millis)
            .unwrap_or_default(),
        max_message_size: dto.max_message_size.map_or(-1, |v| v as i32),
        num_replicas: dto.num_replicas as usize,
        duplicate_window: dto
            .duplicate_window_ms
            .map(Duration::from_millis)
            .unwrap_or_default(),
        description: dto.description,
        ..Default::default()
    }
}

/// Overlay the DTO's fields onto a stream's live config, keeping everything
/// the DTO does not model. Field mapping matches [`dto_to_config`].
fn overlay_stream(mut cfg: Config, dto: StreamConfigDto) -> Config {
    let from_dto = dto_to_config(dto);
    cfg.subjects = from_dto.subjects;
    cfg.retention = from_dto.retention;
    cfg.storage = from_dto.storage;
    cfg.discard = from_dto.discard;
    cfg.max_messages = from_dto.max_messages;
    cfg.max_bytes = from_dto.max_bytes;
    cfg.max_age = from_dto.max_age;
    cfg.max_message_size = from_dto.max_message_size;
    cfg.num_replicas = from_dto.num_replicas;
    cfg.duplicate_window = from_dto.duplicate_window;
    cfg.description = from_dto.description;
    cfg
}

fn state_to_dto(s: &State) -> StreamStateDto {
    StreamStateDto {
        messages: s.messages,
        bytes: s.bytes,
        first_seq: s.first_sequence,
        last_seq: s.last_sequence,
        consumer_count: s.consumer_count as u64,
        num_subjects: s.subjects_count,
        num_deleted: s.deleted_count.unwrap_or(0),
    }
}

/// `-1` (or any non-positive) sentinel for "unlimited" -> `None`.
fn pos_i64(v: i64) -> Option<u64> {
    (v > 0).then_some(v as u64)
}

fn pos_i32(v: i32) -> Option<u64> {
    (v > 0).then_some(v as u64)
}

/// A zero duration means "unlimited / server default" -> `None`.
fn dur_ms(d: Duration) -> Option<u64> {
    (!d.is_zero()).then_some(d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use ns_core::DomainError;

    use super::*;

    fn account(json: &str) -> jetstream::account::Account {
        serde_json::from_str(json).expect("account info parses")
    }

    #[test]
    fn a_watched_value_is_cut_between_characters() {
        assert_eq!(head(b"short", 8), b"short");
        assert_eq!(head(b"0123456789", 4), b"0123");
        // "é" is two bytes: cutting through it must not turn text into "binary".
        assert_eq!(head("abcé".as_bytes(), 4), b"abc");
        assert_eq!(
            head(&[0xff, 0x00, 0xff, 0x00, 0xff], 4),
            &[0xff, 0x00, 0xff, 0x00]
        );
    }

    #[test]
    fn account_info_maps_usage_limits_and_api_level() {
        // Shape of a 2.12 `$JS.API.INFO` reply.
        let a = account(
            r#"{"memory":0,"storage":2048,"reserved_memory":0,"reserved_storage":0,
                "streams":2,"consumers":3,"domain":"hub",
                "limits":{"max_memory":-1,"max_storage":1073741824,"max_streams":10,
                          "max_consumers":-1,"max_ack_pending":-1,"memory_max_stream_bytes":-1,
                          "storage_max_stream_bytes":-1,"max_bytes_required":false},
                "api":{"level":2,"total":120,"errors":4,"inflight":0}}"#,
        );
        assert_eq!(
            account_dto(&a),
            JsAccountInfoDto {
                api_level: 2,
                domain: Some("hub".into()),
                memory: 0,
                storage: 2048,
                streams: 2,
                consumers: 3,
                max_memory: None,
                max_storage: Some(1_073_741_824),
                max_streams: Some(10),
                max_consumers: None,
                api_total: 120,
                api_errors: 4,
            }
        );
    }

    #[test]
    fn account_info_from_a_pre_2_11_server_has_level_zero_and_no_domain() {
        // 2.10 replies have no `api.level` and an empty domain.
        let a = account(
            r#"{"memory":0,"storage":0,"reserved_memory":0,"reserved_storage":0,
                "streams":0,"consumers":0,"domain":"",
                "limits":{"max_memory":-1,"max_storage":-1,"max_streams":-1,
                          "max_consumers":-1,"max_ack_pending":-1,"memory_max_stream_bytes":-1,
                          "storage_max_stream_bytes":-1,"max_bytes_required":false},
                "api":{"total":5,"errors":0}}"#,
        );
        let dto = account_dto(&a);
        assert_eq!(dto.api_level, 0);
        assert_eq!(dto.domain, None);
        assert_eq!(dto.max_storage, None);
    }

    #[test]
    fn dto_config_round_trips_limits_and_kinds() {
        let dto = StreamConfigDto {
            name: "orders".into(),
            subjects: vec!["orders.>".into()],
            retention: StreamRetention::WorkQueue,
            storage: StreamStorage::Memory,
            discard: StreamDiscard::New,
            max_messages: Some(1000),
            max_bytes: None,
            max_age_ms: Some(60_000),
            max_message_size: None,
            num_replicas: 3,
            duplicate_window_ms: None,
            description: Some("test".into()),
        };
        let config = dto_to_config(dto);
        assert_eq!(config.name, "orders");
        assert_eq!(config.max_messages, 1000);
        assert_eq!(config.max_bytes, -1); // None -> unlimited
        assert_eq!(config.max_age, Duration::from_millis(60_000));
        assert_eq!(config.max_message_size, -1);
        assert_eq!(config.num_replicas, 3);
        assert!(matches!(config.retention, RetentionPolicy::WorkQueue));
        assert!(matches!(config.storage, StorageType::Memory));
        assert!(matches!(config.discard, DiscardPolicy::New));

        // Back to a DTO: unlimited sentinels collapse to None.
        let back = config_to_dto(&config);
        assert_eq!(back.max_messages, Some(1000));
        assert_eq!(back.max_bytes, None);
        assert_eq!(back.max_message_size, None);
        assert_eq!(back.max_age_ms, Some(60_000));
    }

    #[test]
    fn err_sniffs_not_found() {
        let e = js_err("get stream", &"stream not found", ErrorCode::Internal);
        assert_eq!(e.code(), ErrorCode::StreamNotFound);
        let e = js_err("x", &"no responders on request", ErrorCode::Internal);
        assert_eq!(e.code(), ErrorCode::JetstreamNotEnabled);
        let e = js_err("x", &"boom", ErrorCode::Internal);
        assert_eq!(e.code(), ErrorCode::Internal);
    }

    #[test]
    fn map_policies_deliver_policy_tags() {
        let mut dto = base_consumer_config("d");

        dto.deliver_policy = "unknown-tag".into();
        assert!(matches!(map_policies(&dto).unwrap().1, DeliverPolicy::All));

        dto.deliver_policy = "last".into();
        assert!(matches!(map_policies(&dto).unwrap().1, DeliverPolicy::Last));

        dto.deliver_policy = "new".into();
        assert!(matches!(map_policies(&dto).unwrap().1, DeliverPolicy::New));

        dto.deliver_policy = "lastPerSubject".into();
        assert!(matches!(
            map_policies(&dto).unwrap().1,
            DeliverPolicy::LastPerSubject
        ));

        dto.deliver_policy = "byStartSequence".into();
        dto.opt_start_seq = Some(42);
        assert!(matches!(
            map_policies(&dto).unwrap().1,
            DeliverPolicy::ByStartSequence { start_sequence: 42 }
        ));

        dto.opt_start_seq = None;
        assert!(
            matches!(
                map_policies(&dto).unwrap().1,
                DeliverPolicy::ByStartSequence { start_sequence: 1 }
            ),
            "no opt_start_seq -> defaults to sequence 1"
        );

        dto.deliver_policy = "byStartTime".into();
        dto.opt_start_time = Some("2026-01-01T00:00:00Z".into());
        assert!(matches!(
            map_policies(&dto).unwrap().1,
            DeliverPolicy::ByStartTime { .. }
        ));

        dto.opt_start_time = Some("not a timestamp".into());
        let err = map_policies(&dto).unwrap_err();
        assert_eq!(err.code(), ErrorCode::InvalidArgument);
    }

    #[test]
    fn overlay_stream_changes_modelled_fields_and_keeps_the_rest() {
        let live = Config {
            name: "S".into(),
            subjects: vec!["s.>".into()],
            sealed: false,
            deny_delete: true,
            deny_purge: true,
            sources: Some(vec![jetstream::stream::Source {
                name: "UPSTREAM".into(),
                ..Default::default()
            }]),
            max_messages_per_subject: 7,
            ..Default::default()
        };
        let mut dto = config_to_dto(&live);
        dto.max_bytes = Some(1 << 20);
        dto.subjects = vec!["s.>".into(), "t.>".into()];
        let out = overlay_stream(live, dto);
        assert_eq!(out.max_bytes, 1 << 20);
        assert_eq!(out.subjects.len(), 2);
        assert!(out.deny_delete && out.deny_purge);
        assert_eq!(out.max_messages_per_subject, 7);
        assert_eq!(out.sources.map(|s| s.len()), Some(1));
    }

    #[test]
    fn overlay_consumer_keeps_multi_filters_and_never_turns_pull_into_push() {
        let live = consumer::Config {
            durable_name: Some("c".into()),
            filter_subjects: vec!["a.>".into(), "b.>".into()],
            description: Some("keep".into()),
            ..Default::default()
        };
        let mut dto = base_consumer_config("c");
        dto.filter_subject = Some("x.>".into());
        dto.deliver_subject = Some("deliver.c".into());
        dto.max_ack_pending = Some(10);
        let out = overlay_consumer(live, dto);
        assert_eq!(out.filter_subjects.len(), 2);
        assert!(out.filter_subject.is_empty());
        assert!(out.deliver_subject.is_none(), "pull consumer became push");
        assert_eq!(out.max_ack_pending, 10);
        assert_eq!(out.description.as_deref(), Some("keep"));
    }

    fn base_consumer_config(durable: &str) -> ConsumerConfigDto {
        ConsumerConfigDto {
            durable_name: durable.to_owned(),
            filter_subject: None,
            ack_policy: "explicit".to_owned(),
            deliver_policy: "all".to_owned(),
            opt_start_seq: None,
            opt_start_time: None,
            deliver_subject: None,
            deliver_group: None,
            max_deliver: None,
            ack_wait_seconds: None,
            max_ack_pending: None,
        }
    }

    /// End-to-end against a live server: pull consumer with `byStartSequence`
    /// actually starts delivery at that sequence (not the beginning), and a
    /// push consumer actually delivers to its subject and reports itself
    /// correctly (`isPull: false`, `deliverSubject` set) — exercising the
    /// exact DTOs the Consumers page sends. Ignored by default; run with a
    /// local `nats-server` on 127.0.0.1:4222 via `cargo test -p ns-nats -- --ignored`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_stream_subjects_lists_concrete_subjects_with_counts() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let raw = jetstream::new(client.clone());
        let js = AsyncJetStream::new(client);
        let pid = std::process::id();
        let name = format!("SUBJ_PROBE_{pid}");
        let _ = raw.delete_stream(&name).await;
        raw.create_stream(Config {
            name: name.clone(),
            subjects: vec![format!("subjprobe.{pid}.>")],
            storage: StorageType::Memory,
            ..Default::default()
        })
        .await
        .expect("create stream");
        for (region, n) in [("eu", 3), ("us", 1), ("apac", 2)] {
            for _ in 0..n {
                raw.publish(format!("subjprobe.{pid}.{region}"), "x".into())
                    .await
                    .expect("publish")
                    .await
                    .expect("ack");
            }
        }
        let (all, truncated) = js
            .stream_subjects(&name, ">", 1000)
            .await
            .expect("subjects");
        let got: Vec<(String, u64)> = all
            .iter()
            .map(|s| (s.subject.clone(), s.messages))
            .collect();
        assert_eq!(
            got,
            vec![
                (format!("subjprobe.{pid}.eu"), 3),
                (format!("subjprobe.{pid}.apac"), 2),
                (format!("subjprobe.{pid}.us"), 1),
            ]
        );
        assert!(!truncated);
        let (capped, truncated) = js.stream_subjects(&name, ">", 2).await.expect("subjects");
        assert_eq!(capped.len(), 2);
        assert!(truncated);
        raw.delete_stream(&name).await.expect("cleanup");
    }

    /// Go clients write an object's `mtime` as the zero time and date it by the
    /// metadata message; the list must show that date, not year 1.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_object_list_dates_entries_without_an_mtime() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let raw = jetstream::new(client.clone());
        let js = AsyncJetStream::new(client);
        let bucket = format!("DATE_PROBE_{}", std::process::id());
        let _ = raw.delete_object_store(&bucket).await;
        let store = raw
            .create_object_store(async_nats::jetstream::object_store::Config {
                bucket: bucket.clone(),
                ..Default::default()
            })
            .await
            .expect("create bucket");
        assert!(js.list_objects(&bucket).await.expect("empty").is_empty());

        let mut data: &[u8] = b"x";
        let mut info = store.put("a.txt", &mut data).await.expect("put");
        info.modified = Some(OffsetDateTime::parse("0001-01-01T00:00:00Z", &Rfc3339).unwrap());
        // Rewrite its metadata the way a Go client would have stored it.
        let mut headers = async_nats::HeaderMap::new();
        headers.insert("Nats-Rollup", "sub");
        raw.publish_with_headers(
            format!(
                "$O.{bucket}.M.{}",
                base64::engine::general_purpose::URL_SAFE.encode("a.txt")
            ),
            headers,
            serde_json::to_vec(&info).unwrap().into(),
        )
        .await
        .expect("publish")
        .await
        .expect("ack");

        let listed = js.list_objects(&bucket).await.expect("list");
        assert_eq!(listed.len(), 1);
        let this_year = OffsetDateTime::now_utc().year().to_string();
        assert!(
            listed[0].modified_rfc3339.starts_with(&this_year),
            "{}",
            listed[0].modified_rfc3339
        );
        raw.delete_object_store(&bucket).await.expect("cleanup");
    }

    /// Browsing must jump over deleted ranges in one request, e.g. a work-queue
    /// stream whose middle was consumed, instead of one round trip per sequence.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_browse_skips_deleted_ranges() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let raw = jetstream::new(client.clone());
        let js = AsyncJetStream::new(client);
        let pid = std::process::id();
        let name = format!("BROWSE_GAP_{pid}");
        let subject = format!("browsegap.{pid}");
        let _ = raw.delete_stream(&name).await;
        let stream = raw
            .create_stream(Config {
                name: name.clone(),
                subjects: vec![subject.clone()],
                storage: StorageType::Memory,
                ..Default::default()
            })
            .await
            .expect("create stream");
        for i in 0..3000u32 {
            raw.publish(subject.clone(), i.to_string().into())
                .await
                .expect("publish")
                .await
                .expect("ack");
        }
        // Delete a big middle range: keep 1..=5 and 2996..=3000.
        for seq in 6..=2995 {
            stream.delete_message(seq).await.expect("delete");
        }

        let started = std::time::Instant::now();
        let page = js.get_messages(&name, 1, 50).await.expect("browse");
        let elapsed = started.elapsed();
        let seqs: Vec<u64> = page.messages.iter().map(|m| m.seq).collect();
        assert_eq!(seqs, vec![1, 2, 3, 4, 5, 2996, 2997, 2998, 2999, 3000]);
        // 10 lookups, not ~3000: generous bound for a slow CI box.
        assert!(elapsed < Duration::from_secs(1), "took {elapsed:?}");

        let tail = js.get_messages(&name, 6, 50).await.expect("browse");
        assert_eq!(tail.messages.first().map(|m| m.seq), Some(2996));
        raw.delete_stream(&name).await.expect("cleanup");
    }

    /// Editing through the DTO must not reset settings the DTO does not model.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_update_keeps_settings_the_dto_does_not_model() {
        use std::collections::HashMap;
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let raw = jetstream::new(client.clone());
        let js = AsyncJetStream::new(client);
        let pid = std::process::id();
        let name = format!("EDIT_PROBE_{pid}");
        let _ = raw.delete_stream(&name).await;

        raw.create_stream(Config {
            name: name.clone(),
            subjects: vec![format!("editprobe.{pid}.>")],
            storage: StorageType::File,
            deny_delete: true,
            allow_rollup: true,
            max_messages_per_subject: 3,
            allow_message_ttl: true,
            compression: Some(jetstream::stream::Compression::S2),
            metadata: HashMap::from([("owner".to_owned(), "team-a".to_owned())]),
            ..Default::default()
        })
        .await
        .expect("create stream");

        // Edit the way the UI does: read the DTO, change two fields, send it back.
        let mut dto = js.get_stream(&name).await.expect("get").config;
        dto.max_messages = Some(500);
        dto.description = Some("edited".to_owned());
        let edited = js.update_stream(dto).await.expect("update stream");
        assert_eq!(edited.config.max_messages, Some(500));
        assert_eq!(edited.config.description.as_deref(), Some("edited"));

        let mut stream = raw.get_stream(&name).await.expect("get stream");
        let cfg = stream.info().await.expect("info").config.clone();
        assert!(cfg.deny_delete, "deny_delete was reset");
        assert!(cfg.allow_rollup, "allow_rollup was reset");
        assert_eq!(cfg.max_messages_per_subject, 3);
        assert!(cfg.allow_message_ttl, "allow_msg_ttl was reset");
        assert_eq!(cfg.compression, Some(jetstream::stream::Compression::S2));
        assert_eq!(
            cfg.metadata.get("owner").map(String::as_str),
            Some("team-a")
        );

        // Consumer: backoff, description and metadata survive an edit.
        stream
            .create_consumer(consumer::pull::Config {
                durable_name: Some("editable".to_owned()),
                description: Some("keep me".to_owned()),
                max_deliver: 5,
                backoff: vec![Duration::from_secs(1), Duration::from_secs(2)],
                metadata: HashMap::from([("tier".to_owned(), "gold".to_owned())]),
                ..Default::default()
            })
            .await
            .expect("create consumer");
        let mut cdto = base_consumer_config("editable");
        cdto.max_deliver = Some(6);
        cdto.max_ack_pending = Some(20);
        cdto.filter_subject = Some(format!("editprobe.{pid}.eu"));
        let info = js
            .update_consumer(&name, cdto)
            .await
            .expect("update consumer");
        assert_eq!(info.max_deliver, Some(6));
        assert_eq!(info.max_ack_pending, Some(20));
        let ccfg = stream.consumer_info("editable").await.expect("info").config;
        assert_eq!(ccfg.description.as_deref(), Some("keep me"));
        assert_eq!(ccfg.backoff.len(), 2, "backoff was reset");
        assert_eq!(ccfg.metadata.get("tier").map(String::as_str), Some("gold"));

        // An update never creates a consumer.
        let missing = js
            .update_consumer(&name, base_consumer_config("does_not_exist"))
            .await;
        assert!(missing.is_err(), "update created a consumer");

        raw.delete_stream(&name).await.expect("cleanup");
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_account_info_reports_api_level_and_counts() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let js = AsyncJetStream::new(client);
        let before = js.account_info().await.expect("account info");
        // Every server new enough to report a level reports >= 1 (2.11+).
        assert!(before.api_level >= 1, "api level: {}", before.api_level);

        let name = format!("ACCT_PROBE_{}", std::process::id());
        js.create_stream(StreamConfigDto {
            name: name.clone(),
            subjects: vec![format!("acctprobe.{}", std::process::id())],
            retention: StreamRetention::Limits,
            storage: StreamStorage::Memory,
            discard: StreamDiscard::Old,
            max_messages: None,
            max_bytes: None,
            max_age_ms: None,
            max_message_size: None,
            num_replicas: 1,
            duplicate_window_ms: None,
            description: None,
        })
        .await
        .expect("create stream");
        let after = js.account_info().await.expect("account info");
        js.delete_stream(&name).await.expect("delete stream");

        // Other live tests create streams concurrently, so only assert that our
        // stream is counted, not an exact delta.
        assert!(after.streams >= 1, "streams: {}", after.streams);
        assert!(after.api_total > before.api_total);
    }

    #[tokio::test]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_pull_by_start_sequence_and_push_consumer_deliver() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect");
        let js = AsyncJetStream::new(client.clone());

        let stream_name = "ns_studio_consumer_verify";
        let subject = "ns.studio.consumer_verify.>";
        // Best-effort cleanup from a previous failed run.
        let _ = js.delete_stream(stream_name).await;

        js.create_stream(StreamConfigDto {
            name: stream_name.into(),
            subjects: vec![subject.into()],
            retention: StreamRetention::Limits,
            storage: StreamStorage::Memory,
            discard: StreamDiscard::Old,
            max_messages: None,
            max_bytes: None,
            max_age_ms: None,
            max_message_size: None,
            num_replicas: 1,
            duplicate_window_ms: None,
            description: None,
        })
        .await
        .expect("create stream");

        // Publish 5 messages (stream sequences 1..=5) before any consumer exists.
        for i in 1..=5u32 {
            client
                .publish(
                    "ns.studio.consumer_verify.push",
                    format!("msg-{i}").into_bytes().into(),
                )
                .await
                .expect("publish");
        }
        client.flush().await.expect("flush");

        // --- pull consumer, byStartSequence starting at 3 ---
        let mut pull_cfg = base_consumer_config("verify-pull");
        pull_cfg.deliver_policy = "byStartSequence".into();
        pull_cfg.opt_start_seq = Some(3);
        let pull_info = js
            .create_consumer(stream_name, pull_cfg)
            .await
            .expect("create pull consumer");
        assert!(pull_info.is_pull, "no deliver_subject -> pull consumer");
        assert!(pull_info.deliver_subject.is_none());
        assert_eq!(pull_info.deliver_policy, "byStartSequence");

        let fetched = js
            .fetch_messages(stream_name, "verify-pull", 10)
            .await
            .expect("fetch");
        let seqs: Vec<u64> = fetched.messages.iter().map(|m| m.stream_seq).collect();
        assert_eq!(
            seqs,
            vec![3, 4, 5],
            "byStartSequence(3) must skip seq 1 and 2, not replay from the start"
        );

        // --- push consumer delivering to a subject ---
        let mut push_cfg = base_consumer_config("verify-push");
        push_cfg.deliver_subject = Some("ns.studio.consumer_verify_out".into());
        let push_info = js
            .create_consumer(stream_name, push_cfg)
            .await
            .expect("create push consumer");
        assert!(!push_info.is_pull, "deliver_subject set -> push consumer");
        assert_eq!(
            push_info.deliver_subject.as_deref(),
            Some("ns.studio.consumer_verify_out")
        );

        let mut sub = client
            .subscribe("ns.studio.consumer_verify_out")
            .await
            .expect("subscribe to push deliver subject");
        let pushed = tokio::time::timeout(Duration::from_secs(3), sub.next())
            .await
            .expect("push consumer delivered within timeout")
            .expect("a message arrived on the deliver subject");
        assert_eq!(
            pushed.payload.as_ref(),
            b"msg-1",
            "push consumer replays from the beginning (default deliver policy)"
        );

        js.delete_stream(stream_name)
            .await
            .expect("cleanup: delete stream");
    }

    /// Pause and resume against a real server, including that editing a paused
    /// consumer leaves it paused and that several filters are all reported.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server (2.11+) on 127.0.0.1:4222"]
    async fn live_pause_and_resume_consumer() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let raw = jetstream::new(client.clone());
        let js = AsyncJetStream::new(client);
        let name = format!("PAUSE_PROBE_{}", std::process::id());
        let stream = raw
            .create_stream(Config {
                name: name.clone(),
                subjects: vec![format!("{name}.>")],
                ..Default::default()
            })
            .await
            .expect("stream");
        stream
            .create_consumer(consumer::pull::Config {
                durable_name: Some("worker".into()),
                filter_subjects: vec![format!("{name}.a"), format!("{name}.b")],
                ..Default::default()
            })
            .await
            .expect("consumer");

        let paused = js
            .set_consumer_pause(&name, "worker", Some(600))
            .await
            .expect("pause");
        assert!(paused.paused);
        let left = paused.pause_remaining_seconds.expect("time left");
        assert!((590..=600).contains(&left), "time left: {left}");
        assert_eq!(paused.filter_subject, None);
        assert_eq!(paused.filter_subjects.len(), 2);

        let edited = js
            .update_consumer(
                &name,
                ConsumerConfigDto {
                    durable_name: "worker".into(),
                    deliver_policy: "all".into(),
                    ack_policy: "explicit".into(),
                    filter_subject: None,
                    max_deliver: Some(7),
                    ack_wait_seconds: Some(30),
                    max_ack_pending: None,
                    deliver_subject: None,
                    deliver_group: None,
                    opt_start_seq: None,
                    opt_start_time: None,
                },
            )
            .await
            .expect("edit while paused");
        assert!(edited.paused, "editing resumed the consumer");

        let resumed = js
            .set_consumer_pause(&name, "worker", None)
            .await
            .expect("resume");
        assert!(!resumed.paused);
        assert_eq!(resumed.pause_remaining_seconds, None);

        raw.delete_stream(&name).await.expect("cleanup");
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_kv_history_watch_and_delete_bucket() {
        let client = async_nats::connect("127.0.0.1:4222")
            .await
            .expect("connect to local nats-server");
        let js = AsyncJetStream::new(client);
        let bucket = format!("HIST_PROBE_{}", std::process::id());
        js.kv_create_bucket(&bucket, 5, None, "memory")
            .await
            .expect("bucket");
        js.kv_put(&bucket, "a", b"one".to_vec()).await.expect("put");

        let mut watch = js.kv_watch(&bucket).await.expect("watch");
        js.kv_put(&bucket, "a", b"two".to_vec()).await.expect("put");
        js.kv_delete(&bucket, "a").await.expect("delete");

        // Only changes made after the watch started.
        let first = watch.next().await.expect("open").expect("change");
        assert_eq!(first.operation, KvOperation::Put);
        assert_eq!(first.value_base64, BASE64.encode(b"two"));
        let second = watch.next().await.expect("open").expect("change");
        assert_eq!(second.operation, KvOperation::Delete);
        assert_eq!(second.value_base64, "");

        let history = js.kv_history(&bucket, "a").await.expect("history");
        let seen: Vec<_> = history.iter().map(|r| (r.revision, r.operation)).collect();
        assert_eq!(
            seen,
            [
                (3, KvOperation::Delete),
                (2, KvOperation::Put),
                (1, KvOperation::Put)
            ]
        );
        assert!(js
            .kv_history(&bucket, "never-written")
            .await
            .expect("empty history")
            .is_empty());

        js.kv_delete_bucket(&bucket).await.expect("delete bucket");
        assert!(js.kv_keys(&bucket).await.is_err());
    }
}
