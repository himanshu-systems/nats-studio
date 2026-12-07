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
    pub base_url: String,
}

/// Request for `/connz`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnzRequest {
    pub base_url: String,
    /// Also return each connection's subscription subjects and its account /
    /// authorized user (`/connz?subs=1&auth=1`). Heavier, so off by default;
    /// the Services view needs it to tell which connection hosts which
    /// micro-service instance.
    pub details: Option<bool>,
}

/// Selected fields from the server's `/varz` general-metrics endpoint.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VarzDto {
    pub server_name: String,
    pub version: String,
    pub connections: u32,
    pub in_msgs: U64,
    pub out_msgs: U64,
    pub in_bytes: U64,
    pub out_bytes: U64,
    pub slow_consumers: U64,
    pub subscriptions: U64,
    pub uptime: String,
    pub cpu: f64,
    pub mem: U64,
}

/// The server's `/connz` connection listing.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnzDto {
    pub num_connections: u32,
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
}
