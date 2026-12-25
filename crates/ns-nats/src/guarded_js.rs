//! [`GuardedJetStream`]: the JetStream adapter with each call raced against the
//! server's permission violations (ADR-0023 §2.3).
//!
//! Every method declares the JetStream API subjects it may publish to. When the
//! server refuses one of them the call fails at once with `PERMISSION_DENIED`
//! naming the subject, instead of waiting for the request timeout. The table
//! below must follow the subjects async-nats uses; if it drifts, a refused call
//! falls back to its timeout: slower, never a wrong error.

use async_trait::async_trait;
use ns_core::{CoreError, JetStreamManager, KvWatch, PurgeSpec};
use ns_types::{
    ConsumerConfigDto, ConsumerInfoDto, FetchMessagesResponse, GetMessagesResponse,
    GetObjectResponse, JsAccountInfoDto, KvBucketDto, KvEntryDto, KvRevisionDto, ObjectBucketDto,
    ObjectInfoDto, StreamConfigDto, StreamInfoDto, SubjectCountDto,
};

use crate::guard::Guard;
use crate::jetstream::AsyncJetStream;

/// The JetStream API prefix (no domain support yet).
const API: &str = "$JS.API";

fn api(suffix: impl AsRef<str>) -> String {
    format!("{API}.{}", suffix.as_ref())
}

/// `subject` itself and every longer subject under it.
fn and_below(subject: String) -> [String; 2] {
    let below = format!("{subject}.>");
    [subject, below]
}

fn stream_info(stream: &str) -> String {
    api(format!("STREAM.INFO.{stream}"))
}

/// Everything a KV or Object store method may touch on its backing stream.
/// Broader than a stream method's list, which is fine: concurrent calls on one
/// bucket under different permissions are not a case the UI produces.
fn store_subjects(stream: &str, data: String) -> Vec<String> {
    let mut out = vec![
        api("STREAM.LIST"),
        stream_info(stream),
        api(format!("STREAM.CREATE.{stream}")),
        api(format!("STREAM.UPDATE.{stream}")),
        api(format!("STREAM.MSG.GET.{stream}")),
        api(format!("STREAM.MSG.DELETE.{stream}")),
        api(format!("STREAM.PURGE.{stream}")),
        data,
    ];
    out.extend(and_below(api(format!("DIRECT.GET.{stream}"))));
    out.extend(and_below(api(format!("CONSUMER.CREATE.{stream}"))));
    out.push(api(format!("CONSUMER.DELETE.{stream}.>")));
    out
}

fn kv(bucket: &str) -> Vec<String> {
    store_subjects(&format!("KV_{bucket}"), format!("$KV.{bucket}.>"))
}

fn obj(bucket: &str) -> Vec<String> {
    store_subjects(&format!("OBJ_{bucket}"), format!("$O.{bucket}.>"))
}

/// The JetStream adapter, guarded.
pub struct GuardedJetStream {
    inner: AsyncJetStream,
    guard: Guard,
}

impl GuardedJetStream {
    pub(crate) fn new(inner: AsyncJetStream, guard: Guard) -> Self {
        Self { inner, guard }
    }
}

#[async_trait]
impl JetStreamManager for GuardedJetStream {
    async fn account_info(&self) -> Result<JsAccountInfoDto, CoreError> {
        self.guard
            .run(vec![api("INFO")], self.inner.account_info())
            .await
    }

    async fn list_streams(&self) -> Result<Vec<StreamInfoDto>, CoreError> {
        self.guard
            .run(vec![api("STREAM.LIST")], self.inner.list_streams())
            .await
    }

    async fn get_stream(&self, name: &str) -> Result<StreamInfoDto, CoreError> {
        self.guard
            .run(vec![stream_info(name)], self.inner.get_stream(name))
            .await
    }

    async fn create_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError> {
        let subjects = vec![api(format!("STREAM.CREATE.{}", config.name))];
        self.guard
            .run(subjects, self.inner.create_stream(config))
            .await
    }

    async fn update_stream(&self, config: StreamConfigDto) -> Result<StreamInfoDto, CoreError> {
        let subjects = vec![
            stream_info(&config.name),
            api(format!("STREAM.UPDATE.{}", config.name)),
        ];
        self.guard
            .run(subjects, self.inner.update_stream(config))
            .await
    }

    async fn delete_stream(&self, name: &str) -> Result<(), CoreError> {
        self.guard
            .run(
                vec![api(format!("STREAM.DELETE.{name}"))],
                self.inner.delete_stream(name),
            )
            .await
    }

    async fn purge_stream(&self, name: &str, spec: PurgeSpec) -> Result<u64, CoreError> {
        let subjects = vec![stream_info(name), api(format!("STREAM.PURGE.{name}"))];
        self.guard
            .run(subjects, self.inner.purge_stream(name, spec))
            .await
    }

    async fn stream_subjects(
        &self,
        stream: &str,
        filter: &str,
        limit: usize,
    ) -> Result<(Vec<SubjectCountDto>, bool), CoreError> {
        self.guard
            .run(
                vec![stream_info(stream)],
                self.inner.stream_subjects(stream, filter, limit),
            )
            .await
    }

    async fn list_consumers(&self, stream: &str) -> Result<Vec<ConsumerInfoDto>, CoreError> {
        let subjects = vec![stream_info(stream), api(format!("CONSUMER.LIST.{stream}"))];
        self.guard
            .run(subjects, self.inner.list_consumers(stream))
            .await
    }

    async fn create_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let mut subjects = vec![stream_info(stream)];
        subjects.extend(and_below(api(format!("CONSUMER.CREATE.{stream}"))));
        self.guard
            .run(subjects, self.inner.create_consumer(stream, config))
            .await
    }

    async fn update_consumer(
        &self,
        stream: &str,
        config: ConsumerConfigDto,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let name = &config.durable_name;
        let mut subjects = vec![
            stream_info(stream),
            api(format!("CONSUMER.INFO.{stream}.{name}")),
        ];
        subjects.extend(and_below(api(format!("CONSUMER.CREATE.{stream}.{name}"))));
        self.guard
            .run(subjects, self.inner.update_consumer(stream, config))
            .await
    }

    async fn delete_consumer(&self, stream: &str, name: &str) -> Result<(), CoreError> {
        let subjects = vec![
            stream_info(stream),
            api(format!("CONSUMER.DELETE.{stream}.{name}")),
        ];
        self.guard
            .run(subjects, self.inner.delete_consumer(stream, name))
            .await
    }

    async fn set_consumer_pause(
        &self,
        stream: &str,
        name: &str,
        seconds: Option<u64>,
    ) -> Result<ConsumerInfoDto, CoreError> {
        let subjects = vec![
            stream_info(stream),
            api(format!("CONSUMER.PAUSE.{stream}.{name}")),
            api(format!("CONSUMER.INFO.{stream}.{name}")),
        ];
        self.guard
            .run(
                subjects,
                self.inner.set_consumer_pause(stream, name, seconds),
            )
            .await
    }

    async fn fetch_messages(
        &self,
        stream: &str,
        consumer: &str,
        batch: u32,
    ) -> Result<FetchMessagesResponse, CoreError> {
        let subjects = vec![
            stream_info(stream),
            api(format!("CONSUMER.INFO.{stream}.{consumer}")),
            api(format!("CONSUMER.MSG.NEXT.{stream}.{consumer}")),
        ];
        self.guard
            .run(subjects, self.inner.fetch_messages(stream, consumer, batch))
            .await
    }

    async fn get_messages(
        &self,
        stream: &str,
        start_seq: u64,
        limit: u32,
    ) -> Result<GetMessagesResponse, CoreError> {
        let mut subjects = vec![stream_info(stream), api(format!("STREAM.MSG.GET.{stream}"))];
        subjects.extend(and_below(api(format!("DIRECT.GET.{stream}"))));
        self.guard
            .run(subjects, self.inner.get_messages(stream, start_seq, limit))
            .await
    }

    async fn delete_message(&self, stream: &str, seq: u64) -> Result<(), CoreError> {
        let subjects = vec![
            stream_info(stream),
            api(format!("STREAM.MSG.DELETE.{stream}")),
        ];
        self.guard
            .run(subjects, self.inner.delete_message(stream, seq))
            .await
    }

    async fn list_buckets(&self) -> Result<Vec<KvBucketDto>, CoreError> {
        self.guard
            .run(vec![api("STREAM.LIST")], self.inner.list_buckets())
            .await
    }

    async fn kv_keys(&self, bucket: &str) -> Result<Vec<String>, CoreError> {
        self.guard.run(kv(bucket), self.inner.kv_keys(bucket)).await
    }

    async fn kv_get(&self, bucket: &str, key: &str) -> Result<Option<KvEntryDto>, CoreError> {
        self.guard
            .run(kv(bucket), self.inner.kv_get(bucket, key))
            .await
    }

    async fn kv_put(&self, bucket: &str, key: &str, value: Vec<u8>) -> Result<u64, CoreError> {
        self.guard
            .run(kv(bucket), self.inner.kv_put(bucket, key, value))
            .await
    }

    async fn kv_delete(&self, bucket: &str, key: &str) -> Result<(), CoreError> {
        self.guard
            .run(kv(bucket), self.inner.kv_delete(bucket, key))
            .await
    }

    async fn kv_history(&self, bucket: &str, key: &str) -> Result<Vec<KvRevisionDto>, CoreError> {
        self.guard
            .run(kv(bucket), self.inner.kv_history(bucket, key))
            .await
    }

    async fn kv_watch(&self, bucket: &str) -> Result<Box<dyn KvWatch>, CoreError> {
        self.guard
            .run(kv(bucket), self.inner.kv_watch(bucket))
            .await
    }

    async fn kv_delete_bucket(&self, bucket: &str) -> Result<(), CoreError> {
        let mut subjects = kv(bucket);
        subjects.push(api(format!("STREAM.DELETE.KV_{bucket}")));
        self.guard
            .run(subjects, self.inner.kv_delete_bucket(bucket))
            .await
    }

    async fn kv_create_bucket(
        &self,
        bucket: &str,
        history: u8,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError> {
        self.guard
            .run(
                kv(bucket),
                self.inner
                    .kv_create_bucket(bucket, history, ttl_secs, storage),
            )
            .await
    }

    async fn list_object_buckets(&self) -> Result<Vec<ObjectBucketDto>, CoreError> {
        self.guard
            .run(vec![api("STREAM.LIST")], self.inner.list_object_buckets())
            .await
    }

    async fn list_objects(&self, bucket: &str) -> Result<Vec<ObjectInfoDto>, CoreError> {
        self.guard
            .run(obj(bucket), self.inner.list_objects(bucket))
            .await
    }

    async fn get_object(&self, bucket: &str, name: &str) -> Result<GetObjectResponse, CoreError> {
        self.guard
            .run(obj(bucket), self.inner.get_object(bucket, name))
            .await
    }

    async fn delete_object(&self, bucket: &str, name: &str) -> Result<(), CoreError> {
        self.guard
            .run(obj(bucket), self.inner.delete_object(bucket, name))
            .await
    }

    async fn object_delete_bucket(&self, bucket: &str) -> Result<(), CoreError> {
        let mut subjects = obj(bucket);
        subjects.push(api(format!("STREAM.DELETE.OBJ_{bucket}")));
        self.guard
            .run(subjects, self.inner.object_delete_bucket(bucket))
            .await
    }

    async fn object_create_bucket(
        &self,
        bucket: &str,
        ttl_secs: Option<u64>,
        storage: &str,
    ) -> Result<(), CoreError> {
        self.guard
            .run(
                obj(bucket),
                self.inner.object_create_bucket(bucket, ttl_secs, storage),
            )
            .await
    }

    async fn object_put(
        &self,
        bucket: &str,
        name: &str,
        data: Vec<u8>,
    ) -> Result<ObjectInfoDto, CoreError> {
        self.guard
            .run(obj(bucket), self.inner.object_put(bucket, name, data))
            .await
    }

    async fn object_put_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<ObjectInfoDto, CoreError> {
        self.guard
            .run(
                obj(bucket),
                self.inner.object_put_file(bucket, name, path, progress),
            )
            .await
    }

    async fn object_get_file(
        &self,
        bucket: &str,
        name: &str,
        path: &str,
        progress: &(dyn Fn(u64, u64) + Send + Sync),
    ) -> Result<(), CoreError> {
        self.guard
            .run(
                obj(bucket),
                self.inner.object_get_file(bucket, name, path, progress),
            )
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ns_core::subject_matches;

    fn covers(patterns: &[String], subject: &str) -> bool {
        patterns.iter().any(|p| subject_matches(p, subject))
    }

    #[test]
    fn consumer_create_covers_every_form_async_nats_sends() {
        let mut subjects = vec![stream_info("ORDERS")];
        subjects.extend(and_below(api("CONSUMER.CREATE.ORDERS")));
        assert!(covers(&subjects, "$JS.API.CONSUMER.CREATE.ORDERS"));
        assert!(covers(&subjects, "$JS.API.CONSUMER.CREATE.ORDERS.puller"));
        assert!(covers(
            &subjects,
            "$JS.API.CONSUMER.CREATE.ORDERS.puller.orders.new"
        ));
        assert!(!covers(&subjects, "$JS.API.CONSUMER.CREATE.OTHER.puller"));
    }

    #[test]
    fn a_list_does_not_claim_a_create() {
        // The readonly case: a refused create must not fail a list beside it.
        assert!(!covers(&[api("STREAM.LIST")], "$JS.API.STREAM.CREATE.X"));
    }

    #[test]
    fn kv_subjects_cover_data_and_direct_get() {
        let s = kv("cfg");
        assert!(covers(&s, "$KV.cfg.app.color"));
        assert!(covers(&s, "$JS.API.DIRECT.GET.KV_cfg.$KV.cfg.app.color"));
        assert!(covers(&s, "$JS.API.STREAM.INFO.KV_cfg"));
        assert!(!covers(&s, "$KV.other.key"));
    }
}
