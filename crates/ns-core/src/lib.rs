//! ns-core — the kernel: strongly-typed IDs, the `DomainError` contract + neutral
//! `CoreError`, secret redaction, a `Clock`, cancellation/task registries, the
//! internal event envelope + `EventPublisher` port, and the infrastructure **port
//! traits** (SecretStore, repositories, NATS client) that adapters implement and
//! the binary wires up. Depends only on `ns-types`.
//!
//! See docs/architecture/00-conventions-and-workspace.md (sections 7 & 10) and
//! docs/architecture/dependency-graph.md (the port-injection pattern).
#![forbid(unsafe_code)]

mod client_event;
mod clock;
mod config;
mod error;
mod event;
mod ids;
mod jetstream;
mod message;
mod ports;
mod redact;
mod runtime;
mod subject;

pub use client_event::{ClientEvent, PermissionViolation};
pub use clock::{Clock, SystemClock};
pub use config::default_settings;
pub use error::{CoreError, DomainError};
pub use event::{Event, EventPublisher, Topic};
pub use ids::{ConnectionId, SavedRequestId, SessionId, SubscriptionId, TaskId};
pub use jetstream::{JetStreamManager, KvWatch, PurgeSpec};
pub use message::{IncomingMessage, OutgoingMessage};
pub use ports::{
    ConnectSpec, ConnectionProfileRepo, NatsClient, NatsClientFactory, NatsClientProvider,
    ResolvedAuth, ResolvedTls, SavedRequestRepo, SecretStore, SettingsRepo, Subscription,
};
pub use redact::{Redacted, SecretString};
pub use runtime::{Backlog, BacklogRegistry, CancellationRegistry, TaskRegistry};
pub use subject::{subject_matches, SubjectPermission};

pub use ns_types::ErrorCode;
