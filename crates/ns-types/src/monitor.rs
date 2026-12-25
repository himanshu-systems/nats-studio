//! Monitoring wire contract: DTOs for the NATS server HTTP monitoring endpoint
//! (`/varz` server metrics, `/connz` client connections).

use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::U64;

/// Request carrying the monitoring base URL (e.g. `http://127.0.0.1:8222`).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorRequest {
    /// The connection being monitored: its access level decides whether its
    /// server's figures may be read. Absent when there is no connection (the
    /// Metrics view can watch an endpoint on its own).
    pub connection_id: Option<String>,
    pub base_url: String,
}

/// Request for `/connz`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnzRequest {
    /// As in [`MonitorRequest::connection_id`].
    pub connection_id: Option<String>,
    pub base_url: String,
    /// Also return each connection's subscription subjects and its account /
    /// authorized user (`/connz?subs=1&auth=1`). Heavier, so off by default;
    /// the Services view needs it to tell which connection hosts which
    /// micro-service instance.
    pub details: Option<bool>,
}

/// Selected fields from the server's `/varz` general-metrics endpoint.
///
/// Every counter is cumulative since the server started (`start`); rates are
/// derived by the UI from two snapshots, divided by the difference of their
/// server-side `now` timestamps.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VarzDto {
    pub server_name: String,
    pub version: String,
    /// When the server process started (RFC 3339). A change between two
    /// snapshots means the server restarted and its counters reset.
    pub start: String,
    /// Server clock when this snapshot was taken (RFC 3339): the timebase for
    /// rates, independent of polling jitter or IPC latency.
    pub now: String,
    /// Current client connections (routes, gateways and leaf nodes excluded).
    pub connections: u32,
    /// Client connections accepted since start, including closed ones.
    pub total_connections: U64,
    /// Configured connection limit (`max_connections`).
    pub max_connections: U64,
    /// Current cluster route connections.
    pub routes: u32,
    /// Current leaf node connections.
    pub leafnodes: u32,
    /// All messages/bytes received or sent, including route, gateway and leaf
    /// node traffic between servers.
    pub in_msgs: U64,
    pub out_msgs: U64,
    pub in_bytes: U64,
    pub out_bytes: U64,
    /// Messages/bytes exchanged with client connections only (`in_client_*`,
    /// `out_client_*`). Unlike a sum over `/connz`, this includes clients that
    /// have since disconnected, so it is the correct basis for client traffic
    /// totals and rates. `None` on servers too old to report them.
    pub in_client_msgs: Option<U64>,
    pub out_client_msgs: Option<U64>,
    pub in_client_bytes: Option<U64>,
    pub out_client_bytes: Option<U64>,
    /// Slow-consumer events since start (cumulative, not currently-slow).
    pub slow_consumers: U64,
    /// Subscriptions across all accounts, including the server's internal
    /// (system account, JetStream, service import) ones.
    pub subscriptions: U64,
    pub uptime: String,
    /// Process CPU usage as a percentage of ONE core: it can exceed 100 on a
    /// multi-core host (the ceiling is `cores * 100`).
    pub cpu: f64,
    /// Resident memory of the server process, in bytes.
    pub mem: U64,
    /// Logical CPU cores the server sees.
    pub cores: u32,
    /// JetStream usage and limits; `None` when JetStream is disabled.
    pub jetstream: Option<VarzJetStreamDto>,
}

/// JetStream usage on one server, from `/varz` → `jetstream`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VarzJetStreamDto {
    /// Bytes used by memory-backed streams.
    pub memory: U64,
    /// Bytes used by file-backed streams.
    pub storage: U64,
    /// Configured memory limit, in bytes.
    pub max_memory: U64,
    /// Configured storage limit, in bytes.
    pub max_storage: U64,
    /// JetStream API requests since start.
    pub api_total: U64,
    /// JetStream API requests that returned an error since start.
    pub api_errors: U64,
}

/// The server's `/connz` connection listing.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnzDto {
    /// Server clock when this listing was taken (RFC 3339).
    pub now: String,
    /// Connections in this page of the listing (the server pages at 1024).
    pub num_connections: u32,
    /// All current client connections on the server; may exceed
    /// `num_connections` when the listing is paged.
    pub total: u32,
    pub connections: Vec<ConnInfoDto>,
}

/// A single client connection from `/connz`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnInfoDto {
    pub cid: U64,
    /// Connection type: `"client"`, `"route"`, `"gateway"`, `"leafnode"`, or
    /// `"system"`. Empty on servers too old to report it. Only `"client"`
    /// traffic is a genuine application produce/consume; the rest is
    /// server-to-server plumbing.
    pub kind: String,
    pub name: Option<String>,
    pub ip: String,
    pub port: u32,
    pub subscriptions: u32,
    pub in_msgs: U64,
    pub out_msgs: U64,
    pub in_bytes: U64,
    pub out_bytes: U64,
    pub lang: Option<String>,
    pub version: Option<String>,
    pub uptime: String,
    /// Round-trip time the server last measured to this client, e.g. `"1.2ms"`.
    pub rtt: Option<String>,
    /// When the connection was established (RFC 3339).
    pub start: Option<String>,
    /// When the server last saw traffic on it (RFC 3339).
    pub last_activity: Option<String>,
    /// Time since that last activity, e.g. `"4s"`.
    pub idle: Option<String>,
    pub tls_version: Option<String>,
    /// Bytes queued on the server, waiting to be written to this client.
    pub pending_bytes: U64,
    /// Only with `ConnzRequest.details`: the NATS account the client is bound to.
    pub account: Option<String>,
    /// Only with `ConnzRequest.details`: the user it authenticated as.
    pub authorized_user: Option<String>,
    /// Only with `ConnzRequest.details`: every subject it subscribes to.
    pub subscriptions_list: Vec<String>,
    /// The same subscriptions, each with its queue group.
    #[serde(default)]
    pub subscriptions_detail: Vec<ConnSubscriptionDto>,
}

/// One subscription of a client connection.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnSubscriptionDto {
    pub subject: String,
    /// Members of a queue group share the messages: each goes to only one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue: Option<String>,
}
