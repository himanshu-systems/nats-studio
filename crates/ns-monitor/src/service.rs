//! [`MonitorService`] — stateless reader of the NATS server HTTP monitoring
//! endpoint. GETs `{base}/varz` and `{base}/connz` and maps the (snake_case)
//! server JSON into the camelCase `ns-types` DTOs.

use std::time::Duration;

use ns_types::{ConnInfoDto, ConnSubscriptionDto, ConnzDto, VarzDto, VarzJetStreamDto};
use serde::Deserialize;

use crate::error::MonitorError;

/// A server that takes the connection and then says nothing (a link gone
/// half-dead after sleep or a network change) must not freeze the pages that
/// poll it.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

/// Reads server metrics (`/varz`) and client connections (`/connz`). Holds a
/// pooled `reqwest::Client`; the base URL is supplied per call.
#[derive(Debug, Clone)]
pub struct MonitorService {
    http: reqwest::Client,
    timeout: Duration,
}

impl Default for MonitorService {
    fn default() -> Self {
        Self::with_timeout(REQUEST_TIMEOUT)
    }
}

impl MonitorService {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A service that gives up on a request after `timeout`.
    #[must_use]
    pub fn with_timeout(timeout: Duration) -> Self {
        Self {
            http: reqwest::Client::default(),
            timeout,
        }
    }

    /// GET `{base_url}/varz` — general server metrics.
    pub async fn varz(&self, base_url: &str) -> Result<VarzDto, MonitorError> {
        let wire: VarzWire = self.get_json(base_url, "varz").await?;
        Ok(wire.into())
    }

    /// GET `{base_url}/connz` — the server's current client connections. With
    /// `details`, also each connection's subscriptions with their queue groups,
    /// and its account/user (`subs=detail&auth=1`), which the server otherwise
    /// omits.
    pub async fn connz(&self, base_url: &str, details: bool) -> Result<ConnzDto, MonitorError> {
        let path = if details {
            "connz?subs=detail&auth=1"
        } else {
            "connz"
        };
        let wire: ConnzWire = self.get_json(base_url, path).await?;
        Ok(wire.into())
    }

    async fn get_json<T: serde::de::DeserializeOwned>(
        &self,
        base_url: &str,
        path: &str,
    ) -> Result<T, MonitorError> {
        let url = format!("{}/{path}", base_url.trim_end_matches('/'));
        let json = self
            .http
            .get(&url)
            .timeout(self.timeout)
            .send()
            .await?
            .error_for_status()?
            .json::<T>()
            .await?;
        Ok(json)
    }
}

// --- wire structs: the NATS monitoring JSON is snake_case (serde default), so
// these deserialize the raw response, then map into the camelCase DTOs. Missing
// fields default rather than fail, since the field set varies by server version.

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct VarzWire {
    server_name: String,
    version: String,
    start: String,
    now: String,
    connections: u32,
    total_connections: u64,
    max_connections: u64,
    routes: u32,
    leafnodes: u32,
    in_msgs: u64,
    out_msgs: u64,
    in_bytes: u64,
    out_bytes: u64,
    // Option (no default value): absent on servers that predate them, and
    // that must stay distinguishable from "zero client traffic".
    in_client_msgs: Option<u64>,
    out_client_msgs: Option<u64>,
    in_client_bytes: Option<u64>,
    out_client_bytes: Option<u64>,
    slow_consumers: u64,
    subscriptions: u64,
    uptime: String,
    cpu: f64,
    mem: u64,
    cores: u32,
    jetstream: Option<VarzJsWire>,
}

/// `/varz` → `jetstream`. With JetStream disabled the server sends `{}`
/// (no `config`), which maps to `None`.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct VarzJsWire {
    config: Option<VarzJsConfigWire>,
    stats: VarzJsStatsWire,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct VarzJsConfigWire {
    max_memory: i64,
    max_storage: i64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct VarzJsStatsWire {
    memory: u64,
    storage: u64,
    api: VarzJsApiWire,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct VarzJsApiWire {
    total: u64,
    errors: u64,
}

impl From<VarzWire> for VarzDto {
    fn from(w: VarzWire) -> Self {
        let jetstream = w.jetstream.and_then(|js| {
            js.config.map(|cfg| VarzJetStreamDto {
                memory: js.stats.memory,
                storage: js.stats.storage,
                // A negative limit means "unset"; report it as 0 (no limit).
                max_memory: u64::try_from(cfg.max_memory).unwrap_or(0),
                max_storage: u64::try_from(cfg.max_storage).unwrap_or(0),
                api_total: js.stats.api.total,
                api_errors: js.stats.api.errors,
            })
        });
        VarzDto {
            server_name: w.server_name,
            version: w.version,
            start: w.start,
            now: w.now,
            connections: w.connections,
            total_connections: w.total_connections,
            max_connections: w.max_connections,
            routes: w.routes,
            leafnodes: w.leafnodes,
            in_msgs: w.in_msgs,
            out_msgs: w.out_msgs,
            in_bytes: w.in_bytes,
            out_bytes: w.out_bytes,
            in_client_msgs: w.in_client_msgs,
            out_client_msgs: w.out_client_msgs,
            in_client_bytes: w.in_client_bytes,
            out_client_bytes: w.out_client_bytes,
            slow_consumers: w.slow_consumers,
            subscriptions: w.subscriptions,
            uptime: w.uptime,
            cpu: w.cpu,
            mem: w.mem,
            cores: w.cores,
            jetstream,
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct ConnzWire {
    now: String,
    num_connections: u32,
    total: u32,
    connections: Vec<ConnInfoWire>,
}

impl From<ConnzWire> for ConnzDto {
    fn from(w: ConnzWire) -> Self {
        ConnzDto {
            now: w.now,
            num_connections: w.num_connections,
            total: w.total,
            connections: w.connections.into_iter().map(Into::into).collect(),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct ConnInfoWire {
    cid: u64,
    kind: String,
    name: Option<String>,
    ip: String,
    port: u32,
    subscriptions: u32,
    in_msgs: u64,
    out_msgs: u64,
    in_bytes: u64,
    out_bytes: u64,
    lang: Option<String>,
    version: Option<String>,
    uptime: String,
    rtt: Option<String>,
    start: Option<String>,
    last_activity: Option<String>,
    idle: Option<String>,
    tls_version: Option<String>,
    pending_bytes: u64,
    account: Option<String>,
    authorized_user: Option<String>,
    subscriptions_list: Vec<String>,
    subscriptions_list_detail: Vec<SubscriptionWire>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct SubscriptionWire {
    subject: String,
    qgroup: Option<String>,
}

impl From<ConnInfoWire> for ConnInfoDto {
    fn from(w: ConnInfoWire) -> Self {
        ConnInfoDto {
            cid: w.cid,
            kind: w.kind,
            name: w.name,
            ip: w.ip,
            port: w.port,
            subscriptions: w.subscriptions,
            in_msgs: w.in_msgs,
            out_msgs: w.out_msgs,
            in_bytes: w.in_bytes,
            out_bytes: w.out_bytes,
            lang: w.lang,
            version: w.version,
            uptime: w.uptime,
            rtt: w.rtt,
            start: w.start,
            last_activity: w.last_activity,
            idle: w.idle,
            tls_version: w.tls_version,
            pending_bytes: w.pending_bytes,
            account: w.account,
            authorized_user: w.authorized_user,
            // `subs=detail` sends only the detailed list, `subs=1` only the
            // plain one: fill both from whichever arrived.
            subscriptions_list: if w.subscriptions_list_detail.is_empty() {
                w.subscriptions_list.clone()
            } else {
                w.subscriptions_list_detail
                    .iter()
                    .map(|s| s.subject.clone())
                    .collect()
            },
            subscriptions_detail: if w.subscriptions_list_detail.is_empty() {
                w.subscriptions_list
                    .into_iter()
                    .map(|subject| ConnSubscriptionDto {
                        subject,
                        queue: None,
                    })
                    .collect()
            } else {
                w.subscriptions_list_detail
                    .into_iter()
                    .map(|s| ConnSubscriptionDto {
                        subject: s.subject,
                        queue: s.qgroup.filter(|q| !q.is_empty()),
                    })
                    .collect()
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use ns_core::DomainError;
    use ns_types::ErrorCode;

    use super::*;

    #[test]
    fn varz_json_maps_to_dto() {
        // Field names taken verbatim from a real `/varz` response.
        let json = r#"{
            "server_name": "nats-1",
            "version": "2.10.7",
            "connections": 3,
            "in_msgs": 100,
            "out_msgs": 200,
            "in_bytes": 1024,
            "out_bytes": 2048,
            "slow_consumers": 0,
            "subscriptions": 12,
            "uptime": "1h2m3s",
            "cpu": 1.5,
            "mem": 40960,
            "ignored_extra_field": true
        }"#;
        let dto: VarzDto = serde_json::from_str::<VarzWire>(json).unwrap().into();
        assert_eq!(dto.server_name, "nats-1");
        assert_eq!(dto.version, "2.10.7");
        assert_eq!(dto.connections, 3);
        assert_eq!(dto.in_msgs, 100);
        assert_eq!(dto.out_msgs, 200);
        assert_eq!(dto.subscriptions, 12);
        assert_eq!(dto.uptime, "1h2m3s");
        assert_eq!(dto.mem, 40960);
    }

    #[test]
    fn varz_rate_inputs_client_counters_and_jetstream_map_through() {
        // Trimmed from a real nats-server 2.15.3 `/varz` (single node, JS on).
        let json = r#"{
            "server_name": "nats-studio-dev", "version": "2.15.3",
            "jetstream": {
                "config": {"max_memory": 268435456, "max_storage": 2147483648, "store_dir": "/data"},
                "stats": {"memory": 0, "storage": 300476, "accounts": 1,
                          "api": {"level": 5, "total": 885, "errors": 12}}
            },
            "start": "2026-12-09T15:42:02.573815798Z",
            "now": "2026-12-09T16:42:15.79514225Z",
            "uptime": "1h0m13s", "mem": 22458368, "cores": 12, "gomaxprocs": 12, "cpu": 14,
            "connections": 5, "total_connections": 55, "max_connections": 1000,
            "routes": 0, "leafnodes": 0,
            "in_msgs": 20009, "in_bytes": 114926,
            "in_client_msgs": 20009, "in_client_bytes": 114926,
            "out_msgs": 23431, "out_bytes": 1388350,
            "out_client_msgs": 23431, "out_client_bytes": 1388350,
            "slow_consumers": 0, "subscriptions": 96
        }"#;
        let dto: VarzDto = serde_json::from_str::<VarzWire>(json).unwrap().into();
        assert_eq!(dto.start, "2026-12-09T15:42:02.573815798Z");
        assert_eq!(dto.now, "2026-12-09T16:42:15.79514225Z");
        assert_eq!(dto.cores, 12);
        assert!((dto.cpu - 14.0).abs() < f64::EPSILON);
        assert_eq!(dto.mem, 22_458_368);
        assert_eq!(dto.total_connections, 55);
        assert_eq!(dto.max_connections, 1000);
        assert_eq!(dto.in_client_msgs, Some(20009));
        assert_eq!(dto.out_client_bytes, Some(1_388_350));
        let js = dto.jetstream.expect("jetstream enabled");
        assert_eq!(js.storage, 300_476);
        assert_eq!(js.max_storage, 2_147_483_648);
        assert_eq!(js.max_memory, 268_435_456);
        assert_eq!(js.api_total, 885);
        assert_eq!(js.api_errors, 12);
    }

    #[test]
    fn varz_cluster_node_keeps_route_traffic_out_of_client_counters() {
        // Real cluster node: `in_msgs` includes route traffic, `in_client_msgs`
        // does not — the two must not be conflated.
        let json = r#"{"server_name":"n1","routes":8,"connections":0,
            "in_msgs":3084,"in_client_msgs":16,"out_msgs":3082,"out_client_msgs":16,
            "jetstream":{}}"#;
        let dto: VarzDto = serde_json::from_str::<VarzWire>(json).unwrap().into();
        assert_eq!(dto.routes, 8);
        assert_eq!(dto.in_msgs, 3084);
        assert_eq!(dto.in_client_msgs, Some(16));
        // `"jetstream": {}` (no config) means JetStream is off on this node.
        assert!(dto.jetstream.is_none());
    }

    #[test]
    fn varz_without_client_counters_reports_none_not_zero() {
        let json = r#"{"in_msgs": 10, "out_msgs": 20}"#;
        let dto: VarzDto = serde_json::from_str::<VarzWire>(json).unwrap().into();
        assert_eq!(dto.in_client_msgs, None);
        assert_eq!(dto.out_client_bytes, None);
        assert!(dto.jetstream.is_none());
    }

    #[test]
    fn connz_json_maps_to_dto() {
        let json = r#"{
            "now": "2026-12-09T16:42:15.802251309Z",
            "num_connections": 1,
            "total": 1,
            "connections": [
                {
                    "cid": 5,
                    "kind": "Client",
                    "name": "publisher",
                    "ip": "127.0.0.1",
                    "port": 52344,
                    "subscriptions": 2,
                    "in_msgs": 10,
                    "out_msgs": 20,
                    "in_bytes": 30,
                    "out_bytes": 40,
                    "lang": "rust",
                    "version": "0.49.0",
                    "uptime": "5s"
                }
            ]
        }"#;
        let dto: ConnzDto = serde_json::from_str::<ConnzWire>(json).unwrap().into();
        assert_eq!(dto.now, "2026-12-09T16:42:15.802251309Z");
        assert_eq!(dto.num_connections, 1);
        assert_eq!(dto.total, 1);
        assert_eq!(dto.connections.len(), 1);
        let c = &dto.connections[0];
        assert_eq!(c.cid, 5);
        assert_eq!(c.kind, "Client");
        assert_eq!(c.name.as_deref(), Some("publisher"));
        assert_eq!(c.ip, "127.0.0.1");
        assert_eq!(c.port, 52344);
        assert_eq!(c.subscriptions, 2);
        assert_eq!(c.lang.as_deref(), Some("rust"));
    }

    #[test]
    fn connz_subscription_detail_keeps_queue_groups() {
        // What `subs=detail` sends: no plain `subscriptions_list`.
        let json = r#"{
            "num_connections": 1,
            "connections": [{
                "cid": 5,
                "subscriptions_list_detail": [
                    {"subject": "orders.*", "qgroup": "workers", "sid": "1"},
                    {"subject": "orders.new", "sid": "2"}
                ]
            }]
        }"#;
        let wire: ConnzWire = serde_json::from_str(json).unwrap();
        let c = &ConnzDto::from(wire).connections[0];
        assert_eq!(c.subscriptions_list, ["orders.*", "orders.new"]);
        assert_eq!(c.subscriptions_detail[0].queue.as_deref(), Some("workers"));
        assert_eq!(c.subscriptions_detail[1].queue, None);
    }

    #[test]
    fn connz_details_fields_map_through() {
        // Shape of a `/connz?subs=1&auth=1` entry for a micro-service instance.
        let json = r#"{
            "num_connections": 1,
            "total": 1,
            "connections": [{
                "cid": 9, "kind": "Client", "type": "nats",
                "ip": "10.0.0.7", "port": 40122, "name": "orders-svc",
                "start": "2026-12-07T10:00:00Z", "last_activity": "2026-12-07T10:05:00Z",
                "rtt": "312µs", "uptime": "5m", "idle": "2s", "pending_bytes": 64,
                "in_msgs": 1, "out_msgs": 2, "in_bytes": 3, "out_bytes": 4,
                "subscriptions": 2, "lang": "go", "version": "1.37.0",
                "tls_version": "1.3", "account": "APP", "authorized_user": "orders",
                "subscriptions_list": ["$SRV.PING.orders.ABC123", "orders.create"]
            }]
        }"#;
        let dto: ConnzDto = serde_json::from_str::<ConnzWire>(json).unwrap().into();
        let c = &dto.connections[0];
        assert_eq!(c.rtt.as_deref(), Some("312µs"));
        assert_eq!(c.start.as_deref(), Some("2026-12-07T10:00:00Z"));
        assert_eq!(c.idle.as_deref(), Some("2s"));
        assert_eq!(c.pending_bytes, 64);
        assert_eq!(c.tls_version.as_deref(), Some("1.3"));
        assert_eq!(c.account.as_deref(), Some("APP"));
        assert_eq!(c.authorized_user.as_deref(), Some("orders"));
        assert_eq!(
            c.subscriptions_list,
            vec![
                "$SRV.PING.orders.ABC123".to_owned(),
                "orders.create".to_owned()
            ]
        );
    }

    #[test]
    fn connz_without_kind_field_defaults_to_empty_string() {
        // Servers too old to report `kind` must still parse — treated as
        // "unknown", not client-vs-internal-filtered out by the frontend.
        let json = r#"{"num_connections":1,"total":1,"connections":[{"cid":1,"ip":"127.0.0.1","port":1,"subscriptions":0,"in_msgs":0,"out_msgs":0,"in_bytes":0,"out_bytes":0,"uptime":"1s"}]}"#;
        let dto: ConnzDto = serde_json::from_str::<ConnzWire>(json).unwrap().into();
        assert_eq!(dto.connections[0].kind, "");
    }

    #[test]
    fn tolerates_missing_fields() {
        // A sparse/older server response must not fail the parse.
        let dto: VarzDto = serde_json::from_str::<VarzWire>("{}").unwrap().into();
        assert_eq!(dto.connections, 0);
        assert_eq!(dto.server_name, "");
        let dto: ConnzDto = serde_json::from_str::<ConnzWire>("{}").unwrap().into();
        assert!(dto.connections.is_empty());
    }

    #[test]
    fn error_codes_and_retriability() {
        assert_eq!(
            MonitorError::Unreachable("x".into()).code(),
            ErrorCode::MonitorUnreachable
        );
        assert_eq!(
            MonitorError::Parse("x".into()).code(),
            ErrorCode::MonitorParseError
        );
        assert!(MonitorError::Unreachable("x".into()).retriable());
        assert!(!MonitorError::Parse("x".into()).retriable());
    }

    #[tokio::test]
    async fn a_server_that_never_answers_is_reported_unreachable() {
        // Takes connections and holds them open without ever replying.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let holding = tokio::spawn(async move {
            let mut open = Vec::new();
            while let Ok((stream, _)) = listener.accept().await {
                open.push(stream);
            }
        });

        // As the app does at start. Deprecated for lacking post-quantum key
        // exchange, which a test that never leaves this machine can do without.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let service = MonitorService::with_timeout(Duration::from_millis(200));
        let err = tokio::time::timeout(Duration::from_secs(5), service.varz(&url))
            .await
            .expect("gives up by itself")
            .expect_err("nothing was answered");
        assert!(matches!(err, MonitorError::Unreachable(_)), "{err}");
        holding.abort();
    }
}
