//! [`ConnectionService`] — the connection manager (spine sub-connection-manager).
//!
//! Built entirely against `ns-core` ports so it is headless and unit-testable:
//! the binary injects a [`ConnectionProfileRepo`] (ns-storage), a [`SecretStore`]
//! (ns-security), a [`NatsClientFactory`] (ns-nats), an [`EventPublisher`]
//! (ns-event), and a [`Clock`]. The service owns the live-connection registry and
//! the status state machine, emitting `ConnectionStatusChanged` / `ServerInfoUpdated`
//! events as connections come and go (the UI never polls).
//!
//! Secret handling: on create/update, secret fields (password/token/seed) are
//! moved into the [`SecretStore`] keyed by `<profileId>::<field>` and the stored
//! profile is left with `None` in those fields — SQLite never holds a secret. On
//! connect, secrets are materialized back into a [`ConnectSpec`].

use std::collections::HashMap;
use std::sync::{Arc, Weak};
use std::time::Duration;

use async_trait::async_trait;
use ns_core::{
    ClientEvent, Clock, ConnectSpec, ConnectionId, ConnectionProfileRepo, CoreError, DomainError,
    ErrorCode, Event, EventPublisher, NatsClient, NatsClientFactory, NatsClientProvider,
    OutgoingMessage, ResolvedAuth, ResolvedTls, SecretStore, SecretString,
};
use ns_types::{
    ConnectionAuth, ConnectionProfile, ConnectionProfileInput, ConnectionStatus,
    ConnectionStatusDto, ConnectionSummary, CredsAuth, Environment, EventPayload, JwtAuth,
    NKeyAuth, PermissionViolationDto, ServerInfoDto, ServerInfoUpdatedDto, SessionIdentityDto,
    TlsConfig, TokenAuth, UserAuthority, UserPasswordAuth,
};
use tokio::sync::{broadcast, RwLock};

use crate::access::{self, Access};
use crate::error::ConnectionError;
use crate::identity::{self, USER_INFO_SUBJECT};

/// How long to wait for the server to say who a connection is (ADR-0023 §2.1).
const IDENTITY_TIMEOUT: Duration = Duration::from_secs(1);

/// Live state of one connection in the registry.
struct ConnectionHandle {
    id: ConnectionId,
    profile_id: String,
    name: String,
    status: ConnectionStatus,
    client: Option<Arc<dyn NatsClient>>,
    server_info: Option<ServerInfoDto>,
    last_error: Option<String>,
    rtt_ms: Option<u64>,
    authority: UserAuthority,
    environment: Option<Environment>,
}

impl ConnectionHandle {
    fn summary(&self) -> ConnectionSummary {
        ConnectionSummary {
            connection_id: self.id.to_string(),
            profile_id: self.profile_id.clone(),
            name: self.name.clone(),
            status: self.status,
            server_info: self.server_info.clone(),
            rtt_ms: self.rtt_ms,
            last_error: self.last_error.clone(),
            authority: self.authority,
            environment: self.environment,
        }
    }
}

/// The connection manager service.
pub struct ConnectionService {
    repo: Arc<dyn ConnectionProfileRepo>,
    secrets: Arc<dyn SecretStore>,
    factory: Arc<dyn NatsClientFactory>,
    events: Arc<dyn EventPublisher>,
    clock: Arc<dyn Clock>,
    connections: Arc<RwLock<HashMap<ConnectionId, ConnectionHandle>>>,
}

fn secret_key(profile_id: &str, field: &str) -> String {
    format!("{profile_id}::{field}")
}

/// Secret field names stored per profile.
const SECRET_FIELDS: [&str; 4] = ["password", "token", "nkey_seed", "jwt_seed"];

/// An inbox prefix must be plain subject tokens: no wildcards or whitespace,
/// no empty tokens, and not a `$` system subject. Blank means "default".
fn validate_inbox_prefix(prefix: Option<&str>) -> Result<(), ConnectionError> {
    let Some(prefix) = prefix.map(str::trim).filter(|p| !p.is_empty()) else {
        return Ok(());
    };
    let problem = if prefix.chars().any(char::is_whitespace) {
        Some("no spaces")
    } else if prefix.contains(['*', '>']) {
        Some("no wildcards")
    } else if prefix.starts_with('$') {
        Some("it can't start with $")
    } else if prefix.split('.').any(str::is_empty) {
        Some("no empty tokens")
    } else {
        None
    };
    match problem {
        Some(problem) => Err(ConnectionError::Invalid(format!(
            "inbox prefix \"{prefix}\": {problem}"
        ))),
        None => Ok(()),
    }
}

impl ConnectionService {
    #[must_use]
    pub fn new(
        repo: Arc<dyn ConnectionProfileRepo>,
        secrets: Arc<dyn SecretStore>,
        factory: Arc<dyn NatsClientFactory>,
        events: Arc<dyn EventPublisher>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            repo,
            secrets,
            factory,
            events,
            clock,
            connections: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    // --- profile CRUD -----------------------------------------------------

    pub async fn list_profiles(&self) -> Result<Vec<ConnectionProfile>, ConnectionError> {
        Ok(self.repo.list().await?)
    }

    pub async fn get_profile(
        &self,
        id: &str,
    ) -> Result<Option<ConnectionProfile>, ConnectionError> {
        Ok(self.repo.get(id).await?)
    }

    pub async fn create_profile(
        &self,
        input: ConnectionProfileInput,
    ) -> Result<ConnectionProfile, ConnectionError> {
        validate_inbox_prefix(input.options.inbox_prefix.as_deref())?;
        let id = ConnectionId::new().to_string();
        let auth = self.stash_secrets(&id, &input.auth).await?;
        let profile = ConnectionProfile {
            id,
            name: input.name,
            servers: input.servers,
            auth,
            tls: input.tls,
            monitor_url: input.monitor_url,
            options: input.options,
            authority: input.authority,
            environment: input.environment,
        };
        self.repo.upsert(&profile).await?;
        Ok(profile)
    }

    pub async fn update_profile(
        &self,
        profile: ConnectionProfile,
    ) -> Result<ConnectionProfile, ConnectionError> {
        if self.repo.get(&profile.id).await?.is_none() {
            return Err(ConnectionError::ProfileNotFound(profile.id));
        }
        validate_inbox_prefix(profile.options.inbox_prefix.as_deref())?;
        let auth = self.stash_secrets(&profile.id, &profile.auth).await?;
        let updated = ConnectionProfile { auth, ..profile };
        self.repo.upsert(&updated).await?;
        // A changed access level applies to open connections at once: someone
        // who just made a profile read-only expects it to be read-only now.
        let authority = updated.authority.unwrap_or_default();
        for handle in self.connections.write().await.values_mut() {
            if handle.profile_id == updated.id {
                handle.authority = authority;
                handle.environment = updated.environment;
            }
        }
        Ok(updated)
    }

    pub async fn delete_profile(&self, id: &str) -> Result<(), ConnectionError> {
        for field in SECRET_FIELDS {
            // Best-effort: a profile need not have every secret.
            let _ = self.secrets.delete(&secret_key(id, field)).await;
        }
        self.repo.delete(id).await?;
        Ok(())
    }

    // --- connection lifecycle --------------------------------------------

    pub async fn connect(&self, profile_id: &str) -> Result<ConnectionSummary, ConnectionError> {
        let profile = self
            .repo
            .get(profile_id)
            .await?
            .ok_or_else(|| ConnectionError::ProfileNotFound(profile_id.to_owned()))?;

        // Materialize secrets first — a missing credential is a config error, not
        // a connection attempt, so we fail before creating a handle/emitting.
        let auth = self.materialize_auth(profile_id, &profile.auth).await?;
        let tls = profile.tls.as_ref().filter(|t| t.enabled).map(map_tls);
        let spec = ConnectSpec {
            servers: profile.servers.clone(),
            auth,
            tls,
            name: Some(profile.name.clone()),
            connect_timeout: Duration::from_millis(profile.options.connect_timeout_ms),
            ping_interval: Duration::from_millis(profile.options.ping_interval_ms),
            no_echo: profile.options.no_echo,
            inbox_prefix: profile
                .options
                .inbox_prefix
                .as_deref()
                .map(str::trim)
                .filter(|p| !p.is_empty())
                .map(str::to_owned),
        };

        let conn_id = ConnectionId::new();
        self.connections.write().await.insert(
            conn_id.clone(),
            ConnectionHandle {
                id: conn_id.clone(),
                profile_id: profile_id.to_owned(),
                name: profile.name.clone(),
                status: ConnectionStatus::Connecting,
                client: None,
                server_info: None,
                last_error: None,
                rtt_ms: None,
                authority: profile.authority.unwrap_or_default(),
                environment: profile.environment,
            },
        );
        self.emit_status(&conn_id, ConnectionStatus::Connecting, None, None);

        match self.factory.connect(&spec).await {
            Ok(client) => {
                let info = client.server_info().await;
                if let Some(events) = client.events() {
                    self.spawn_event_watch(&conn_id, Arc::downgrade(&client), events);
                }
                let summary = {
                    let mut map = self.connections.write().await;
                    let handle = map
                        .get_mut(&conn_id)
                        .expect("handle inserted above still present");
                    handle.status = ConnectionStatus::Connected;
                    handle.client = Some(client);
                    handle.server_info = info.clone();
                    handle.summary()
                };
                if let Some(si) = info {
                    self.emit_server_info(&conn_id, si);
                }
                if summary.authority != UserAuthority::ReadWrite {
                    tracing::info!(
                        connection = %summary.name,
                        authority = ?summary.authority,
                        "connection is held to a limited access level"
                    );
                }
                self.emit_status(&conn_id, ConnectionStatus::Connected, None, None);
                Ok(summary)
            }
            Err(err) => {
                let message = err.user_message();
                if let Some(handle) = self.connections.write().await.get_mut(&conn_id) {
                    handle.status = ConnectionStatus::Failed;
                    handle.last_error = Some(message.clone());
                }
                self.emit_status(&conn_id, ConnectionStatus::Failed, Some(message), None);
                Err(ConnectionError::Core(err))
            }
        }
    }

    pub async fn disconnect(&self, connection_id: &str) -> Result<(), ConnectionError> {
        let conn_id = parse_conn_id(connection_id)?;
        let handle = self
            .connections
            .write()
            .await
            .remove(&conn_id)
            .ok_or_else(|| ConnectionError::ConnectionNotFound(connection_id.to_owned()))?;
        if let Some(client) = handle.client {
            let _ = client.drain().await; // best-effort graceful close
        }
        self.emit_status(&conn_id, ConnectionStatus::Disconnected, None, None);
        Ok(())
    }

    /// Refuse `access` if the connection's profile doesn't allow it (ADR-0020).
    /// Every command that reads data or changes something calls this first.
    pub async fn require(
        &self,
        connection_id: &str,
        access: Access,
    ) -> Result<(), ConnectionError> {
        let conn_id = parse_conn_id(connection_id)?;
        let map = self.connections.read().await;
        let handle = map
            .get(&conn_id)
            .ok_or_else(|| ConnectionError::ConnectionNotFound(connection_id.to_owned()))?;
        access::check(handle.authority, access).inspect_err(|_| {
            tracing::warn!(
                connection = %handle.name,
                authority = ?handle.authority,
                needed = ?access,
                "refused by the connection's access level"
            );
        })
    }

    pub async fn list_connections(&self) -> Vec<ConnectionSummary> {
        self.connections
            .read()
            .await
            .values()
            .map(ConnectionHandle::summary)
            .collect()
    }

    pub async fn get_status(&self, connection_id: &str) -> Option<ConnectionStatusDto> {
        let conn_id = parse_conn_id(connection_id).ok()?;
        let map = self.connections.read().await;
        map.get(&conn_id).map(|h| ConnectionStatusDto {
            connection_id: h.id.to_string(),
            status: h.status,
            last_error: h.last_error.clone(),
            rtt_ms: h.rtt_ms,
        })
    }

    /// Measure and record the round-trip time of a live connection.
    pub async fn ping(&self, connection_id: &str) -> Result<u64, ConnectionError> {
        let conn_id = parse_conn_id(connection_id)?;
        let client = {
            let map = self.connections.read().await;
            map.get(&conn_id)
                .and_then(|h| h.client.clone())
                .ok_or_else(|| ConnectionError::ConnectionNotFound(connection_id.to_owned()))?
        };
        let rtt = client.rtt().await?;
        // Return microseconds: localhost RTT is routinely sub-millisecond, so
        // millisecond resolution floors to 0 and the latency graph looks empty.
        // The connection summary keeps its coarser `rtt_ms`.
        let micros = u64::try_from(rtt.as_micros()).unwrap_or(u64::MAX);
        if let Some(handle) = self.connections.write().await.get_mut(&conn_id) {
            handle.rtt_ms = Some(micros / 1000);
        }
        Ok(micros)
    }

    /// Who the server says this connection is, and what its permissions allow
    /// (ADR-0023 §2.1). A server that won't or can't say gives an `unknown`
    /// identity with the reason, not an error.
    pub async fn identity(
        &self,
        connection_id: &str,
    ) -> Result<SessionIdentityDto, ConnectionError> {
        let conn_id = parse_conn_id(connection_id)?;
        let (client, profile_id) = {
            let map = self.connections.read().await;
            let handle = map
                .get(&conn_id)
                .ok_or_else(|| ConnectionError::ConnectionNotFound(connection_id.to_owned()))?;
            let client = handle
                .client
                .clone()
                .ok_or_else(|| ConnectionError::ConnectionNotFound(connection_id.to_owned()))?;
            (client, handle.profile_id.clone())
        };
        // Replies arrive under the profile's inbox prefix: the "replies" check
        // must look there.
        let inbox_prefix = self
            .repo
            .get(&profile_id)
            .await?
            .and_then(|p| p.options.inbox_prefix)
            .map(|p| p.trim().to_owned())
            .filter(|p| !p.is_empty())
            .unwrap_or_else(|| "_INBOX".to_owned());
        let request = OutgoingMessage::new(USER_INFO_SUBJECT, Vec::new());
        Ok(match client.request(request, IDENTITY_TIMEOUT).await {
            Ok(reply) => identity::from_user_info(&reply.payload, &inbox_prefix),
            Err(err) => identity::from_request_error(&err),
        })
    }

    // --- helpers ----------------------------------------------------------

    /// Move any provided secrets into the [`SecretStore`] and return the auth
    /// with secret fields cleared (safe to persist). Absent secrets are left
    /// untouched in the store (so an update that doesn't re-enter a password
    /// keeps the existing one).
    async fn stash_secrets(
        &self,
        profile_id: &str,
        auth: &ConnectionAuth,
    ) -> Result<ConnectionAuth, ConnectionError> {
        Ok(match auth {
            ConnectionAuth::None => ConnectionAuth::None,
            ConnectionAuth::UserPassword(UserPasswordAuth { username, password }) => {
                self.store_if_some(profile_id, "password", password.as_deref())
                    .await?;
                ConnectionAuth::UserPassword(UserPasswordAuth {
                    username: username.clone(),
                    password: None,
                })
            }
            ConnectionAuth::Token(TokenAuth { token }) => {
                self.store_if_some(profile_id, "token", token.as_deref())
                    .await?;
                ConnectionAuth::Token(TokenAuth { token: None })
            }
            ConnectionAuth::NKey(NKeyAuth { seed }) => {
                self.store_if_some(profile_id, "nkey_seed", seed.as_deref())
                    .await?;
                ConnectionAuth::NKey(NKeyAuth { seed: None })
            }
            ConnectionAuth::Jwt(JwtAuth { jwt, seed }) => {
                self.store_if_some(profile_id, "jwt_seed", seed.as_deref())
                    .await?;
                ConnectionAuth::Jwt(JwtAuth {
                    jwt: jwt.clone(),
                    seed: None,
                })
            }
            // `.creds` is referenced by path (not a stored secret).
            ConnectionAuth::Creds(creds) => ConnectionAuth::Creds(creds.clone()),
        })
    }

    async fn store_if_some(
        &self,
        profile_id: &str,
        field: &str,
        value: Option<&str>,
    ) -> Result<(), ConnectionError> {
        if let Some(v) = value {
            self.secrets
                .set(&secret_key(profile_id, field), SecretString::new(v))
                .await?;
        }
        Ok(())
    }

    async fn materialize_auth(
        &self,
        profile_id: &str,
        auth: &ConnectionAuth,
    ) -> Result<ResolvedAuth, ConnectionError> {
        Ok(match auth {
            ConnectionAuth::None => ResolvedAuth::None,
            ConnectionAuth::UserPassword(UserPasswordAuth { username, .. }) => {
                ResolvedAuth::UserPassword {
                    username: username.clone(),
                    password: self.get_secret(profile_id, "password").await?,
                }
            }
            ConnectionAuth::Token(_) => {
                ResolvedAuth::Token(self.get_secret(profile_id, "token").await?)
            }
            ConnectionAuth::NKey(_) => ResolvedAuth::NKey {
                seed: self.get_secret(profile_id, "nkey_seed").await?,
            },
            ConnectionAuth::Jwt(JwtAuth { jwt, .. }) => ResolvedAuth::Jwt {
                jwt: jwt.clone(),
                seed: self.get_secret(profile_id, "jwt_seed").await?,
            },
            ConnectionAuth::Creds(CredsAuth { creds_path }) => ResolvedAuth::Creds {
                path: creds_path.clone(),
            },
        })
    }

    async fn get_secret(
        &self,
        profile_id: &str,
        field: &str,
    ) -> Result<SecretString, ConnectionError> {
        self.secrets
            .get(&secret_key(profile_id, field))
            .await?
            .ok_or_else(|| ConnectionError::MissingSecret(field.to_owned()))
    }

    /// Follow a live client's events for as long as the connection is in the
    /// registry: async-nats reconnects by itself, and this keeps the status and
    /// server info honest while it does (ADR-0023 §2.5). Holds the client weakly
    /// so a disconnect still closes it.
    fn spawn_event_watch(
        &self,
        conn_id: &ConnectionId,
        client: Weak<dyn NatsClient>,
        mut events: broadcast::Receiver<ClientEvent>,
    ) {
        let watch = EventWatch {
            conn_id: conn_id.clone(),
            client,
            connections: Arc::clone(&self.connections),
            events: Arc::clone(&self.events),
            clock: Arc::clone(&self.clock),
        };
        tokio::spawn(async move {
            loop {
                let event = match events.recv().await {
                    Ok(event) => event,
                    // Dropped events: the next one still carries the current state.
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                };
                if !watch.apply(event).await {
                    break;
                }
            }
        });
    }

    fn emit_status(
        &self,
        conn_id: &ConnectionId,
        status: ConnectionStatus,
        last_error: Option<String>,
        rtt_ms: Option<u64>,
    ) {
        let payload = EventPayload::ConnectionStatusChanged(ConnectionStatusDto {
            connection_id: conn_id.to_string(),
            status,
            last_error,
            rtt_ms,
        });
        self.events.publish(Event::new(
            payload,
            Some(conn_id.to_string()),
            self.clock.now(),
        ));
    }

    fn emit_server_info(&self, conn_id: &ConnectionId, server_info: ServerInfoDto) {
        let payload = EventPayload::ServerInfoUpdated(ServerInfoUpdatedDto {
            connection_id: conn_id.to_string(),
            server_info,
        });
        self.events.publish(Event::new(
            payload,
            Some(conn_id.to_string()),
            self.clock.now(),
        ));
    }
}

/// What one connection's event watcher needs from the service.
struct EventWatch {
    conn_id: ConnectionId,
    client: Weak<dyn NatsClient>,
    connections: Arc<RwLock<HashMap<ConnectionId, ConnectionHandle>>>,
    events: Arc<dyn EventPublisher>,
    clock: Arc<dyn Clock>,
}

impl EventWatch {
    /// Apply one client event; false once the connection is gone.
    async fn apply(&self, event: ClientEvent) -> bool {
        let Some(client) = self.client.upgrade() else {
            return false;
        };
        match event {
            ClientEvent::Connected => {
                let info = client.server_info().await;
                if let Some(si) = info.clone() {
                    self.publish(EventPayload::ServerInfoUpdated(ServerInfoUpdatedDto {
                        connection_id: self.conn_id.to_string(),
                        server_info: si,
                    }));
                }
                self.set_status(ConnectionStatus::Connected, None, info)
                    .await
            }
            ClientEvent::Disconnected => {
                self.set_status(ConnectionStatus::Reconnecting, None, None)
                    .await
            }
            ClientEvent::AuthorizationViolation => {
                self.set_status(
                    ConnectionStatus::Failed,
                    Some("the server rejected the credentials".to_owned()),
                    None,
                )
                .await
            }
            ClientEvent::Closed => {
                // A user disconnect removes the handle first, so a handle still
                // present means the client gave up on its own.
                self.set_status(
                    ConnectionStatus::Failed,
                    Some("the connection was closed".to_owned()),
                    None,
                )
                .await;
                false
            }
            ClientEvent::PermissionViolation(v) => {
                self.publish(EventPayload::PermissionViolation(PermissionViolationDto {
                    connection_id: self.conn_id.to_string(),
                    operation: v.operation,
                    subject: v.subject,
                    queue: v.queue,
                    attributed: v.attributed,
                }));
                true
            }
            ClientEvent::LameDuckMode
            | ClientEvent::SlowConsumer(_)
            | ClientEvent::ServerError(_)
            | ClientEvent::ClientError(_) => true,
        }
    }

    /// Record and announce a status change; false if the connection is gone.
    async fn set_status(
        &self,
        status: ConnectionStatus,
        last_error: Option<String>,
        server_info: Option<ServerInfoDto>,
    ) -> bool {
        {
            let mut map = self.connections.write().await;
            let Some(handle) = map.get_mut(&self.conn_id) else {
                return false;
            };
            if handle.status == status && handle.last_error == last_error {
                return true;
            }
            handle.status = status;
            handle.last_error.clone_from(&last_error);
            if server_info.is_some() {
                handle.server_info = server_info;
            }
        }
        self.publish(EventPayload::ConnectionStatusChanged(ConnectionStatusDto {
            connection_id: self.conn_id.to_string(),
            status,
            last_error,
            rtt_ms: None,
        }));
        true
    }

    fn publish(&self, payload: EventPayload) {
        self.events.publish(Event::new(
            payload,
            Some(self.conn_id.to_string()),
            self.clock.now(),
        ));
    }
}

#[async_trait]
impl NatsClientProvider for ConnectionService {
    async fn client(&self, connection_id: &str) -> Result<Arc<dyn NatsClient>, CoreError> {
        let conn_id = connection_id
            .parse::<ConnectionId>()
            .map_err(|_| CoreError::coded(ErrorCode::NotFound, "unknown connection", false))?;
        self.connections
            .read()
            .await
            .get(&conn_id)
            .and_then(|handle| handle.client.clone())
            .ok_or_else(|| {
                CoreError::coded(
                    ErrorCode::ConnectionClosed,
                    "connection is not connected",
                    false,
                )
            })
    }
}

fn parse_conn_id(s: &str) -> Result<ConnectionId, ConnectionError> {
    s.parse::<ConnectionId>()
        .map_err(|_| ConnectionError::ConnectionNotFound(s.to_owned()))
}

fn map_tls(tls: &TlsConfig) -> ResolvedTls {
    ResolvedTls {
        ca_cert_path: tls.ca_cert_path.clone(),
        client_cert_path: tls.client_cert_path.clone(),
        client_key_path: tls.client_key_path.clone(),
        insecure_skip_verify: tls.insecure_skip_verify,
        sni: tls.sni.clone(),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use async_trait::async_trait;
    use ns_core::{
        CoreError, DomainError, ErrorCode, IncomingMessage, OutgoingMessage, Subscription,
    };
    use ns_types::ConnectionOptions;
    use time::OffsetDateTime;

    use super::*;

    // ---- mock ports ----

    #[derive(Default)]
    struct MockRepo {
        profiles: RwLock<HashMap<String, ConnectionProfile>>,
    }
    #[async_trait]
    impl ConnectionProfileRepo for MockRepo {
        async fn list(&self) -> Result<Vec<ConnectionProfile>, CoreError> {
            Ok(self.profiles.read().await.values().cloned().collect())
        }
        async fn get(&self, id: &str) -> Result<Option<ConnectionProfile>, CoreError> {
            Ok(self.profiles.read().await.get(id).cloned())
        }
        async fn upsert(&self, profile: &ConnectionProfile) -> Result<(), CoreError> {
            self.profiles
                .write()
                .await
                .insert(profile.id.clone(), profile.clone());
            Ok(())
        }
        async fn delete(&self, id: &str) -> Result<(), CoreError> {
            self.profiles.write().await.remove(id);
            Ok(())
        }
    }

    #[derive(Default)]
    struct MockSecrets {
        map: RwLock<HashMap<String, String>>,
    }
    #[async_trait]
    impl SecretStore for MockSecrets {
        async fn set(&self, key: &str, secret: SecretString) -> Result<(), CoreError> {
            self.map
                .write()
                .await
                .insert(key.to_owned(), secret.expose().to_owned());
            Ok(())
        }
        async fn get(&self, key: &str) -> Result<Option<SecretString>, CoreError> {
            Ok(self.map.read().await.get(key).map(SecretString::new))
        }
        async fn delete(&self, key: &str) -> Result<(), CoreError> {
            self.map.write().await.remove(key);
            Ok(())
        }
        async fn available(&self) -> bool {
            true
        }
    }

    /// `events`: when set, the client reports events sent on it.
    struct MockClient {
        events: Option<broadcast::Sender<ClientEvent>>,
    }
    #[async_trait]
    impl NatsClient for MockClient {
        fn events(&self) -> Option<broadcast::Receiver<ClientEvent>> {
            self.events.as_ref().map(broadcast::Sender::subscribe)
        }
        async fn server_info(&self) -> Option<ServerInfoDto> {
            Some(ServerInfoDto {
                server_id: "NATEST".into(),
                server_name: "test-server".into(),
                version: "2.10.25".into(),
                proto: 1,
                host: "127.0.0.1".into(),
                port: 4222,
                max_payload: 1_048_576,
                jetstream: true,
                auth_required: false,
                tls_required: false,
                client_id: Some(1),
                cluster: None,
            })
        }
        async fn rtt(&self) -> Result<Duration, CoreError> {
            Ok(Duration::from_millis(3))
        }
        async fn flush(&self) -> Result<(), CoreError> {
            Ok(())
        }
        async fn drain(&self) -> Result<(), CoreError> {
            Ok(())
        }
        async fn publish(&self, _message: OutgoingMessage) -> Result<(), CoreError> {
            Ok(())
        }
        async fn subscribe(
            &self,
            _subject: &str,
            _queue_group: Option<String>,
        ) -> Result<Box<dyn Subscription>, CoreError> {
            Err(CoreError::coded(ErrorCode::Internal, "mock", false))
        }
        async fn request(
            &self,
            _message: OutgoingMessage,
            _timeout: Duration,
        ) -> Result<IncomingMessage, CoreError> {
            Err(CoreError::coded(ErrorCode::Internal, "mock", false))
        }
    }

    struct MockFactory {
        fail: bool,
        events: Option<broadcast::Sender<ClientEvent>>,
    }
    #[async_trait]
    impl NatsClientFactory for MockFactory {
        async fn connect(&self, _spec: &ConnectSpec) -> Result<Arc<dyn NatsClient>, CoreError> {
            if self.fail {
                Err(CoreError::coded(
                    ErrorCode::ConnectionTimeout,
                    "no route to host",
                    true,
                ))
            } else {
                Ok(Arc::new(MockClient {
                    events: self.events.clone(),
                }))
            }
        }
    }

    #[derive(Default)]
    struct CapturingPublisher {
        events: Mutex<Vec<Event>>,
    }
    impl EventPublisher for CapturingPublisher {
        fn publish(&self, event: Event) {
            self.events.lock().unwrap().push(event);
        }
    }
    impl CapturingPublisher {
        fn statuses(&self) -> Vec<ConnectionStatus> {
            self.events
                .lock()
                .unwrap()
                .iter()
                .filter_map(|e| match &e.payload {
                    EventPayload::ConnectionStatusChanged(dto) => Some(dto.status),
                    _ => None,
                })
                .collect()
        }
        fn server_info_count(&self) -> usize {
            self.events
                .lock()
                .unwrap()
                .iter()
                .filter(|e| matches!(e.payload, EventPayload::ServerInfoUpdated(_)))
                .count()
        }
    }

    #[derive(Default)]
    struct FixedClock;
    impl Clock for FixedClock {
        fn now(&self) -> OffsetDateTime {
            OffsetDateTime::UNIX_EPOCH
        }
    }

    fn service(
        fail: bool,
    ) -> (
        ConnectionService,
        Arc<MockSecrets>,
        Arc<MockRepo>,
        Arc<CapturingPublisher>,
    ) {
        service_with(fail, None)
    }

    fn service_with(
        fail: bool,
        client_events: Option<broadcast::Sender<ClientEvent>>,
    ) -> (
        ConnectionService,
        Arc<MockSecrets>,
        Arc<MockRepo>,
        Arc<CapturingPublisher>,
    ) {
        let repo = Arc::new(MockRepo::default());
        let secrets = Arc::new(MockSecrets::default());
        let events = Arc::new(CapturingPublisher::default());
        let svc = ConnectionService::new(
            repo.clone(),
            secrets.clone(),
            Arc::new(MockFactory {
                fail,
                events: client_events,
            }),
            events.clone(),
            Arc::new(FixedClock),
        );
        (svc, secrets, repo, events)
    }

    fn user_pass_input() -> ConnectionProfileInput {
        ConnectionProfileInput {
            name: "local".into(),
            servers: vec!["nats://127.0.0.1:4222".into()],
            auth: ConnectionAuth::UserPassword(UserPasswordAuth {
                username: "admin".into(),
                password: Some("s3cret".into()),
            }),
            tls: None,
            monitor_url: None,
            options: ConnectionOptions {
                max_reconnects: None,
                reconnect_delay_ms: 2000,
                connect_timeout_ms: 5000,
                ping_interval_ms: 30000,
                no_echo: false,
                inbox_prefix: None,
            },
            authority: None,
            environment: None,
        }
    }

    #[tokio::test]
    async fn create_profile_stashes_secret_and_redacts() {
        let (svc, secrets, repo, _) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();

        // returned + persisted profile carry no password
        match &profile.auth {
            ConnectionAuth::UserPassword(u) => assert!(u.password.is_none()),
            _ => panic!("wrong auth kind"),
        }
        let stored = repo.get(&profile.id).await.unwrap().unwrap();
        match &stored.auth {
            ConnectionAuth::UserPassword(u) => assert!(u.password.is_none()),
            _ => panic!("wrong auth kind"),
        }
        // secret landed in the store under the derived key
        let key = secret_key(&profile.id, "password");
        assert_eq!(secrets.get(&key).await.unwrap().unwrap().expose(), "s3cret");
    }

    #[tokio::test]
    async fn connect_success_drives_connected_and_emits_events() {
        let (svc, _, _, events) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();

        let summary = svc.connect(&profile.id).await.unwrap();
        assert_eq!(summary.status, ConnectionStatus::Connected);
        assert!(summary.server_info.is_some());

        assert_eq!(
            events.statuses(),
            vec![ConnectionStatus::Connecting, ConnectionStatus::Connected]
        );
        assert_eq!(events.server_info_count(), 1);
        assert_eq!(svc.list_connections().await.len(), 1);
    }

    #[tokio::test]
    async fn a_profile_access_level_is_enforced_and_applies_at_once() {
        let (svc, _, _, _) = service(false);
        let mut input = user_pass_input();
        input.authority = Some(UserAuthority::Read);
        let profile = svc.create_profile(input).await.unwrap();
        let summary = svc.connect(&profile.id).await.unwrap();
        assert_eq!(summary.authority, UserAuthority::Read);
        let id = summary.connection_id;

        svc.require(&id, Access::Read).await.unwrap();
        let refused = svc.require(&id, Access::Write).await.unwrap_err();
        assert_eq!(refused.code(), ErrorCode::PermissionDenied);
        assert!(!refused.retriable());

        // Editing the profile changes the open connection too.
        let write_only = ConnectionProfile {
            authority: Some(UserAuthority::Write),
            environment: None,
            ..profile.clone()
        };
        svc.update_profile(write_only).await.unwrap();
        svc.require(&id, Access::Write).await.unwrap();
        assert!(svc.require(&id, Access::Read).await.is_err());

        // Back to no limit.
        let unlimited = ConnectionProfile {
            authority: None,
            environment: None,
            ..profile
        };
        svc.update_profile(unlimited).await.unwrap();
        assert_eq!(
            svc.list_connections().await[0].authority,
            UserAuthority::ReadWrite
        );
        svc.require(&id, Access::Read).await.unwrap();
        svc.require(&id, Access::Write).await.unwrap();

        // An unknown connection is refused, not let through.
        svc.disconnect(&id).await.unwrap();
        assert_eq!(
            svc.require(&id, Access::Read).await.unwrap_err().code(),
            ErrorCode::NotFound
        );
    }

    #[test]
    fn inbox_prefix_validation() {
        assert!(validate_inbox_prefix(None).is_ok());
        assert!(validate_inbox_prefix(Some("  ")).is_ok());
        assert!(validate_inbox_prefix(Some("_INBOX_team")).is_ok());
        assert!(validate_inbox_prefix(Some("_INBOX.team")).is_ok());
        for bad in ["_INBOX.*", "a.>", "$SYS", "a..b", ".a", "a b"] {
            assert!(validate_inbox_prefix(Some(bad)).is_err(), "{bad}");
        }
    }

    /// async-nats reconnects by itself; its events must show in the status
    /// (ADR-0023 §2.5), and refusals must reach the UI as their own event.
    #[tokio::test]
    async fn client_events_drive_status_and_report_violations() {
        let (tx, _) = broadcast::channel(16);
        let (svc, _, _, events) = service_with(false, Some(tx.clone()));
        let profile = svc.create_profile(user_pass_input()).await.unwrap();
        let summary = svc.connect(&profile.id).await.unwrap();
        let id = summary.connection_id;
        let settle = || tokio::time::sleep(Duration::from_millis(20));

        tx.send(ClientEvent::Disconnected).unwrap();
        settle().await;
        assert_eq!(
            svc.get_status(&id).await.unwrap().status,
            ConnectionStatus::Reconnecting
        );

        tx.send(ClientEvent::Connected).unwrap();
        settle().await;
        assert_eq!(
            svc.get_status(&id).await.unwrap().status,
            ConnectionStatus::Connected
        );
        assert_eq!(
            events.server_info_count(),
            2,
            "server info refreshed on reconnect"
        );

        tx.send(ClientEvent::PermissionViolation(
            ns_core::PermissionViolation {
                operation: ns_types::PermissionOperation::Publish,
                subject: "secret.x".into(),
                queue: None,
                attributed: false,
            },
        ))
        .unwrap();
        tx.send(ClientEvent::AuthorizationViolation).unwrap();
        settle().await;
        let failed = svc.get_status(&id).await.unwrap();
        assert_eq!(failed.status, ConnectionStatus::Failed);
        assert!(failed
            .last_error
            .unwrap()
            .contains("rejected the credentials"));

        assert_eq!(
            events.statuses(),
            vec![
                ConnectionStatus::Connecting,
                ConnectionStatus::Connected,
                ConnectionStatus::Reconnecting,
                ConnectionStatus::Connected,
                ConnectionStatus::Failed,
            ]
        );
        let violations = events
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| matches!(&e.payload, EventPayload::PermissionViolation(v) if v.subject == "secret.x"))
            .count();
        assert_eq!(violations, 1);
    }

    #[tokio::test]
    async fn connect_failure_drives_failed_and_errors() {
        let (svc, _, _, events) = service(true);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();

        let err = svc.connect(&profile.id).await.unwrap_err();
        assert_eq!(err.code(), ErrorCode::ConnectionTimeout);
        assert_eq!(
            events.statuses(),
            vec![ConnectionStatus::Connecting, ConnectionStatus::Failed]
        );
        // the failed connection is retained with its error
        let conns = svc.list_connections().await;
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0].status, ConnectionStatus::Failed);
        assert!(conns[0].last_error.is_some());
    }

    #[tokio::test]
    async fn connect_with_missing_secret_errors_before_dialing() {
        let (svc, secrets, repo, events) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();
        // wipe the stored secret to simulate a keychain miss
        secrets
            .map
            .write()
            .await
            .remove(&secret_key(&profile.id, "password"));
        let _ = repo;

        let err = svc.connect(&profile.id).await.unwrap_err();
        assert_eq!(err.code(), ErrorCode::AuthFailed);
        // no handle created, no events emitted
        assert!(events.statuses().is_empty());
        assert!(svc.list_connections().await.is_empty());
    }

    #[tokio::test]
    async fn disconnect_removes_and_emits() {
        let (svc, _, _, events) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();
        let summary = svc.connect(&profile.id).await.unwrap();

        svc.disconnect(&summary.connection_id).await.unwrap();
        assert!(svc.list_connections().await.is_empty());
        assert_eq!(
            *events.statuses().last().unwrap(),
            ConnectionStatus::Disconnected
        );

        // disconnecting an unknown id errors
        assert!(svc.disconnect(&summary.connection_id).await.is_err());
    }

    #[tokio::test]
    async fn delete_profile_removes_profile_and_secret() {
        let (svc, secrets, repo, _) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();

        svc.delete_profile(&profile.id).await.unwrap();
        assert!(repo.get(&profile.id).await.unwrap().is_none());
        assert!(secrets
            .get(&secret_key(&profile.id, "password"))
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn ping_records_rtt() {
        let (svc, _, _, _) = service(false);
        let profile = svc.create_profile(user_pass_input()).await.unwrap();
        let summary = svc.connect(&profile.id).await.unwrap();
        let micros = svc.ping(&summary.connection_id).await.unwrap();
        assert_eq!(micros, 3_000); // mock rtt is 3ms == 3000µs
        let status = svc.get_status(&summary.connection_id).await.unwrap();
        assert_eq!(status.rtt_ms, Some(3));
    }
}
