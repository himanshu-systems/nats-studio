//! [`ClientEvent`]: what a live NATS client reports about itself, in neutral
//! terms (ADR-0023 §2.3, §2.5). The `async-nats` adapter translates its own
//! events into these; `ns-connection` turns them into connection status and
//! UI events.

use ns_types::PermissionOperation;

/// A server refusal of one operation; the connection stays open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionViolation {
    pub operation: PermissionOperation,
    pub subject: String,
    pub queue: Option<String>,
    /// True when a running call was failed by it (see the DTO of the same name).
    pub attributed: bool,
}

/// An event from a live client connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientEvent {
    /// (Re)connected to a server.
    Connected,
    /// The connection dropped; the client is reconnecting by itself.
    Disconnected,
    /// The client is closed and will not reconnect.
    Closed,
    /// The server is shutting down (lame duck mode); expect a reconnect.
    LameDuckMode,
    /// The server rejected the credentials (also while reconnecting).
    AuthorizationViolation,
    /// The server refused one operation.
    PermissionViolation(PermissionViolation),
    /// A subscription fell behind and messages were dropped (by subscription id).
    SlowConsumer(u64),
    /// Any other server `-ERR` text.
    ServerError(String),
    /// A client-side failure the library reported.
    ClientError(String),
}
