//! Connection contract: profiles, auth, TLS, live status, server info, metrics,
//! and the request/response DTOs for the `connection_*` commands.
//!
//! Secret fields (`password`, `token`, `seed`) are `Option<String>`: the frontend
//! sends them on create/update, and they are returned as `null` (redacted) on read
//! — the real secret lives in the OS keychain (ns-security), never in SQLite.

use crate::U64;
use serde::{Deserialize, Serialize};
use typeshare::typeshare;

/// Authentication strategy for a connection profile.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "camelCase")]
pub enum ConnectionAuth {
    None,
    UserPassword(UserPasswordAuth),
    Token(TokenAuth),
    Creds(CredsAuth),
    NKey(NKeyAuth),
    Jwt(JwtAuth),
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPasswordAuth {
    pub username: String,
    pub password: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenAuth {
    pub token: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredsAuth {
    pub creds_path: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NKeyAuth {
    pub seed: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JwtAuth {
    pub jwt: String,
    pub seed: Option<String>,
}

/// TLS / mTLS configuration for a connection.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsConfig {
    pub enabled: bool,
    pub ca_cert_path: Option<String>,
    pub client_cert_path: Option<String>,
    pub client_key_path: Option<String>,
    pub insecure_skip_verify: bool,
    pub sni: Option<String>,
}

/// Tunable connection behaviour. Reconnection is driven by our own supervisor,
/// so `max_reconnects: None` means "retry forever".
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionOptions {
    pub max_reconnects: Option<u32>,
    pub reconnect_delay_ms: U64,
    pub connect_timeout_ms: U64,
    pub ping_interval_ms: U64,
    pub no_echo: bool,
    /// Prefix for the reply subjects of requests (default `_INBOX`). Needed when
    /// the user may only subscribe under a team prefix such as `_INBOX_team`,
    /// otherwise no reply can reach it (ADR-0023 §2.3).
    #[serde(default)]
    pub inbox_prefix: Option<String>,
}

/// What NATS Studio itself will do on a connection (ADR-0020). It narrows what
/// the server allows and never widens it. A guardrail against accidents, not a
/// security boundary: the NATS server's permissions are that.
#[typeshare]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UserAuthority {
    /// Look at everything, change nothing.
    Read,
    /// Publish and change things; see names and settings, but not data.
    Write,
    /// Everything the server allows.
    #[default]
    ReadWrite,
}

/// What the server behind a connection is used for. The UI warns on, and asks
/// more before deleting from, a production one.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Environment {
    Development,
    Staging,
    Production,
}

/// A stored connection profile (has an `id`).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    pub servers: Vec<String>,
    pub auth: ConnectionAuth,
    pub tls: Option<TlsConfig>,
    /// HTTP monitoring base URL (e.g. `http://host:8222`). When unset, the UI
    /// derives one from the first server's host on the conventional port 8222.
    pub monitor_url: Option<String>,
    pub options: ConnectionOptions,
    /// Absent means [`UserAuthority::ReadWrite`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authority: Option<UserAuthority>,
    /// Absent means the connection is not labelled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
}

/// A profile being created (no `id` yet).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfileInput {
    pub name: String,
    pub servers: Vec<String>,
    pub auth: ConnectionAuth,
    pub tls: Option<TlsConfig>,
    pub monitor_url: Option<String>,
    pub options: ConnectionOptions,
    /// Absent means [`UserAuthority::ReadWrite`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authority: Option<UserAuthority>,
    /// Absent means the connection is not labelled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
}

/// The lifecycle state of a live connection.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionStatus {
    Disconnected,
    Connecting,
    Connected,
    Reconnecting,
    Failed,
}

/// Negotiated server information (from the NATS `INFO` handshake).
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfoDto {
    pub server_id: String,
    pub server_name: String,
    pub version: String,
    pub proto: i32,
    pub host: String,
    pub port: u16,
    pub max_payload: U64,
    pub jetstream: bool,
    pub auth_required: bool,
    pub tls_required: bool,
    pub client_id: Option<U64>,
    pub cluster: Option<String>,
}

/// Per-connection traffic counters.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionMetricsDto {
    pub connection_id: String,
    pub in_msgs: U64,
    pub out_msgs: U64,
    pub in_bytes: U64,
    pub out_bytes: U64,
    pub reconnects: U64,
    pub rtt_ms: Option<U64>,
}

/// A live connection's at-a-glance state, returned by `connection_list` / `connection_connect`.
#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionSummary {
    pub connection_id: String,
    pub profile_id: String,
    pub name: String,
    pub status: ConnectionStatus,
    pub server_info: Option<ServerInfoDto>,
    pub rtt_ms: Option<U64>,
    pub last_error: Option<String>,
    /// The access level this connection is held to, from its profile.
    pub authority: UserAuthority,
    /// The label from its profile, if it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
}

/// Who the server says a connection is, and what its permissions allow
/// (ADR-0023 §2.1). Returned by `connection_identity`.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionIdentityDto {
    /// `server` when the server answered `$SYS.REQ.USER.INFO`, else `unknown`.
    pub source: IdentitySource,
    /// The user: a name, or the public key (`U…`) of an NKey user.
    pub user: Option<String>,
    /// The account's name (its public key in operator mode if it has no name).
    pub account: Option<String>,
    /// The server that answered, and its cluster.
    pub server_name: Option<String>,
    pub cluster: Option<String>,
    /// Publish permissions; `None` means unrestricted.
    pub publish: Option<SubjectPermissionDto>,
    /// Subscribe permissions; `None` means unrestricted.
    pub subscribe: Option<SubjectPermissionDto>,
    /// The user may answer requests it receives, even where it may not publish.
    pub allow_responses: bool,
    /// Seconds until the credentials expire, when they do.
    pub expires_in_secs: Option<U64>,
    /// What the permissions allow, checked with the server's subject rules.
    pub checks: Vec<CapabilityCheckDto>,
    /// Why the identity is unknown (`source == unknown`).
    pub reason: Option<String>,
}

#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IdentitySource {
    Server,
    Unknown,
}

/// One direction of a user's permissions: an allow list (absent = everything)
/// and a deny list. Deny wins.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectPermissionDto {
    pub allow: Option<Vec<String>>,
    pub deny: Vec<String>,
}

/// Whether the permissions allow one kind of operation.
#[typeshare]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapabilityCheckDto {
    /// What was checked: `streams.list`, `messages.read`, `streams.create`,
    /// `streams.delete`, `consumers.create` or `replies`.
    pub id: String,
    pub access: CapabilityAccess,
    /// The subject pattern checked, `*` standing for any name.
    pub subject: String,
}

/// `partial`: allowed for some names only (e.g. one stream), not for any.
#[typeshare]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CapabilityAccess {
    Yes,
    Partial,
    No,
}

// --- request / response DTOs for connection_* commands ---

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListProfilesResponse {
    pub profiles: Vec<ConnectionProfile>,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetProfileRequest {
    pub id: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProfileRequest {
    pub profile: ConnectionProfileInput,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileRequest {
    pub profile: ConnectionProfile,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProfileRequest {
    pub id: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionRequest {
    pub profile: ConnectionProfileInput,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub profile_id: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionRef {
    pub connection_id: String,
}

#[typeshare]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListConnectionsResponse {
    pub connections: Vec<ConnectionSummary>,
}
