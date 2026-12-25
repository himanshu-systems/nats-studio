//! The `async-nats` adapter: `AsyncNatsFactory` establishes connections from a
//! [`ns_core::ConnectSpec`] and hands back an [`AsyncNatsClient`] implementing the
//! [`ns_core::NatsClient`] port.
//!
//! Reconnection is left to async-nats, which retries without limit and replays
//! subscriptions (ADR-0023 §2.5). Its events are translated into
//! [`ns_core::ClientEvent`]s by the [`Guard`], which also fails denied operations
//! at once instead of letting them time out (§2.3); `ns-connection` turns the
//! events into connection status.
//!
//! TLS is applied via a `rustls::ClientConfig` produced by a builder INJECTED at
//! the composition root (`tls_client_config`). Keeping the builder out of this
//! crate preserves the layering rule — `ns-nats` must not depend on `ns-security`,
//! which owns the `ring`-based rustls config (CA roots, mTLS client cert/key, and
//! the `insecure_skip_verify` opt-in). All three modes flow through the one seam.

use std::sync::Arc;
use std::time::Duration;

use async_nats::{ConnectErrorKind, ConnectOptions, HeaderMap, Request, ServerAddr};
use async_trait::async_trait;
use ns_core::{
    ClientEvent, ConnectSpec, CoreError, IncomingMessage, JetStreamManager, NatsClient,
    NatsClientFactory, OutgoingMessage, ResolvedAuth, ResolvedTls, Subscription,
};
use ns_types::ServerInfoDto;
use tokio::sync::{broadcast, oneshot};

use crate::error::NatsError;
use crate::guard::{Guard, Registration};
use crate::guarded_js::GuardedJetStream;
use crate::jetstream::AsyncJetStream;
use crate::violation::ParsedViolation;

/// A live NATS connection implementing the `ns-core` port.
pub struct AsyncNatsClient {
    client: async_nats::Client,
    guard: Guard,
}

impl AsyncNatsClient {
    /// Access the underlying `async-nats` client (for the pub/sub/JetStream
    /// crates built on top of the connection in later phases).
    #[must_use]
    pub fn raw(&self) -> &async_nats::Client {
        &self.client
    }
}

#[async_trait]
impl NatsClient for AsyncNatsClient {
    async fn server_info(&self) -> Option<ServerInfoDto> {
        Some(map_server_info(&self.client.server_info()))
    }

    async fn rtt(&self) -> Result<Duration, CoreError> {
        // ponytail: async-nats 0.53 has no public ping, and flush() completes when
        // the write buffer reaches the socket, not on the server's PONG, so this
        // measures local write latency rather than a true round trip.
        let start = std::time::Instant::now();
        self.client
            .flush()
            .await
            .map_err(|e| NatsError::Io(e.to_string()))?;
        Ok(start.elapsed())
    }

    async fn flush(&self) -> Result<(), CoreError> {
        self.client
            .flush()
            .await
            .map_err(|e| NatsError::Io(e.to_string()).into())
    }

    async fn drain(&self) -> Result<(), CoreError> {
        // The app is letting go: if the server is down, stop the reconnect loop,
        // which would otherwise outlive every handle (async-nats cannot end it).
        self.guard.stop();
        // Flush pending writes; the connection closes when the last handle drops.
        // A flush waits for a live connection, so a dead server must not hang it.
        match tokio::time::timeout(DRAIN_FLUSH_TIMEOUT, self.client.flush()).await {
            Ok(result) => result.map_err(|e| NatsError::Io(e.to_string()).into()),
            Err(_) => Ok(()),
        }
    }

    async fn publish(&self, message: OutgoingMessage) -> Result<(), CoreError> {
        let OutgoingMessage {
            subject,
            payload,
            reply,
            headers,
        } = message;
        let result = match (reply, to_header_map(&headers)) {
            (Some(reply), Some(h)) => {
                self.client
                    .publish_with_reply_and_headers(subject, reply, h, payload.into())
                    .await
            }
            (Some(reply), None) => {
                self.client
                    .publish_with_reply(subject, reply, payload.into())
                    .await
            }
            (None, Some(h)) => {
                self.client
                    .publish_with_headers(subject, h, payload.into())
                    .await
            }
            (None, None) => self.client.publish(subject, payload.into()).await,
        };
        result.map_err(|e| NatsError::Io(e.to_string()).into())
    }

    async fn publish_confirmed(
        &self,
        message: OutgoingMessage,
        window: Duration,
    ) -> Result<(), CoreError> {
        // Register before publishing so a fast refusal cannot slip past.
        let (_watch, denied) = self.guard.watch_publish(&message.subject);
        self.publish(message).await?;
        self.flush().await?;
        match tokio::time::timeout(window, denied).await {
            Ok(Ok(violation)) => Err(self.guard.denial(&violation)),
            _ => Ok(()),
        }
    }

    async fn subscribe(
        &self,
        subject: &str,
        queue_group: Option<String>,
    ) -> Result<Box<dyn Subscription>, CoreError> {
        let (registration, denied) = self
            .guard
            .watch_subscription(subject, queue_group.as_deref());
        let subscriber = match queue_group {
            Some(group) => self.client.queue_subscribe(subject.to_owned(), group).await,
            None => self.client.subscribe(subject.to_owned()).await,
        }
        .map_err(|e| NatsError::Io(e.to_string()))?;
        Ok(Box::new(AsyncNatsSubscription {
            inner: subscriber,
            guard: self.guard.clone(),
            _registration: registration,
            denied: Some(denied),
            error: None,
        }))
    }

    async fn request(
        &self,
        message: OutgoingMessage,
        timeout: Duration,
    ) -> Result<IncomingMessage, CoreError> {
        let OutgoingMessage {
            subject,
            payload,
            headers,
            ..
        } = message;
        let mut request = Request::new()
            .payload(payload.into())
            .timeout(Some(timeout));
        if let Some(h) = to_header_map(&headers) {
            request = request.headers(h);
        }
        let call = async {
            self.client
                .send_request(subject.clone(), request)
                .await
                .map_err(map_request_error)
        };
        let reply = self.guard.run(vec![subject.clone()], call).await?;
        Ok(map_message(reply))
    }

    async fn jetstream(&self) -> Result<Arc<dyn JetStreamManager>, CoreError> {
        Ok(Arc::new(GuardedJetStream::new(
            AsyncJetStream::new(self.client.clone()),
            self.guard.clone(),
        )))
    }

    fn events(&self) -> Option<broadcast::Receiver<ClientEvent>> {
        Some(self.guard.subscribe_events())
    }
}

/// A live subscription wrapping an `async-nats` `Subscriber` (a message stream).
/// It ends, with the server's reason, if the server refuses the subscription.
struct AsyncNatsSubscription {
    inner: async_nats::Subscriber,
    guard: Guard,
    _registration: Registration,
    denied: Option<oneshot::Receiver<ParsedViolation>>,
    error: Option<CoreError>,
}

#[async_trait]
impl Subscription for AsyncNatsSubscription {
    async fn next(&mut self) -> Option<IncomingMessage> {
        use futures::StreamExt;
        let Some(denied) = self.denied.as_mut() else {
            return self.inner.next().await.map(map_message);
        };
        tokio::select! {
            message = self.inner.next() => message.map(map_message),
            violation = denied => {
                self.denied = None;
                match violation {
                    Ok(violation) => {
                        self.error = Some(self.guard.denial(&violation));
                        None
                    }
                    // The watch went away without a refusal: keep streaming.
                    Err(_) => self.inner.next().await.map(map_message),
                }
            }
        }
    }

    fn take_error(&mut self) -> Option<CoreError> {
        self.error.take()
    }

    async fn unsubscribe(&mut self) -> Result<(), CoreError> {
        self.inner
            .unsubscribe()
            .await
            .map_err(|e| NatsError::Io(e.to_string()).into())
    }
}

fn to_header_map(headers: &[(String, String)]) -> Option<HeaderMap> {
    if headers.is_empty() {
        return None;
    }
    let mut map = HeaderMap::new();
    for (name, value) in headers {
        map.insert(name.as_str(), value.as_str());
    }
    Some(map)
}

fn map_message(message: async_nats::Message) -> IncomingMessage {
    let headers = message
        .headers
        .map(|h| {
            h.iter()
                .flat_map(|(name, values)| {
                    values
                        .iter()
                        .map(move |v| (name.to_string(), v.to_string()))
                })
                .collect()
        })
        .unwrap_or_default();
    IncomingMessage {
        subject: message.subject.to_string(),
        payload: message.payload.to_vec(),
        reply: message.reply.map(|r| r.to_string()),
        headers,
    }
}

fn map_request_error(err: async_nats::client::RequestError) -> CoreError {
    use async_nats::client::RequestErrorKind;
    match err.kind() {
        RequestErrorKind::NoResponders => NatsError::NoResponders.into(),
        RequestErrorKind::TimedOut => NatsError::Timeout("request timed out".to_owned()).into(),
        _ => NatsError::Io(err.to_string()).into(),
    }
}

/// Builds a [`rustls::ClientConfig`] from resolved TLS material. Injected from the
/// composition root so `ns-nats` needn't depend on `ns-security` (the layering
/// rule) — the concrete builder is `ns_security::client_config`.
pub type TlsConfigBuilder =
    Arc<dyn Fn(&ResolvedTls) -> Result<rustls::ClientConfig, CoreError> + Send + Sync>;

/// Establishes `async-nats` connections from a [`ConnectSpec`].
#[derive(Clone)]
pub struct AsyncNatsFactory {
    tls_config_builder: TlsConfigBuilder,
}

impl AsyncNatsFactory {
    /// Create a factory with the injected TLS `ClientConfig` builder.
    #[must_use]
    pub fn new(tls_config_builder: TlsConfigBuilder) -> Self {
        Self { tls_config_builder }
    }
}

#[async_trait]
impl NatsClientFactory for AsyncNatsFactory {
    async fn connect(&self, spec: &ConnectSpec) -> Result<Arc<dyn NatsClient>, CoreError> {
        let guard = Guard::new(spec.inbox_prefix.as_deref());
        let on_event = guard.clone();
        let parked = guard.clone();
        let options = build_options(spec, &self.tls_config_builder)?
            .event_callback(move |event| {
                on_event.handle(event);
                async {}
            })
            .reconnect_delay_callback(move |attempts| {
                reconnect_delay(attempts, parked.is_stopped())
            });
        let addrs = parse_servers(&spec.servers)?;
        let client = options
            .connect(addrs)
            .await
            .map_err(|e| map_connect_error(&e))?;
        Ok(Arc::new(AsyncNatsClient { client, guard }))
    }
}

/// How long a disconnect waits for pending writes to reach the server.
const DRAIN_FLUSH_TIMEOUT: Duration = Duration::from_secs(2);

/// Delay between reconnect attempts of a stopped client: long enough to be
/// silent, since async-nats offers no way to end its reconnect loop.
const PARKED_RECONNECT_DELAY: Duration = Duration::from_secs(24 * 60 * 60);

/// async-nats' own backoff (at once, then 2^(n-1) ms, at most 4 s), except
/// for a stopped client (rejected credentials, or the app let go of it).
fn reconnect_delay(attempts: usize, stopped: bool) -> Duration {
    if stopped {
        return PARKED_RECONNECT_DELAY;
    }
    if attempts <= 1 {
        return Duration::ZERO;
    }
    let exp = u32::try_from(attempts - 1).unwrap_or(u32::MAX);
    Duration::from_millis(2_u64.saturating_pow(exp)).min(Duration::from_secs(4))
}

/// Say what failed, instead of calling every failure a timeout (ADR-0023 §2.4).
fn map_connect_error(err: &async_nats::ConnectError) -> NatsError {
    let detail = err.to_string();
    match err.kind() {
        ConnectErrorKind::AuthorizationViolation | ConnectErrorKind::Authentication => {
            NatsError::Rejected(detail)
        }
        // The library's advice names its own Rust functions: leave that off.
        ConnectErrorKind::Tls => NatsError::Tls(
            detail
                .split_once("; tls_server_name()")
                .map_or(detail.as_str(), |(what, _)| what)
                .to_owned(),
        ),
        ConnectErrorKind::TimedOut => NatsError::Connect(detail),
        ConnectErrorKind::ServerParse | ConnectErrorKind::Configuration => {
            NatsError::InvalidAddress(detail)
        }
        ConnectErrorKind::Dns | ConnectErrorKind::Io | ConnectErrorKind::MaxReconnects => {
            NatsError::Unreachable(detail)
        }
    }
}

/// Parse the profile's server URLs into `async-nats` addresses.
fn parse_servers(servers: &[String]) -> Result<Vec<ServerAddr>, NatsError> {
    if servers.is_empty() {
        return Err(NatsError::InvalidAddress(
            "no server URLs configured".to_owned(),
        ));
    }
    servers
        .iter()
        .map(|s| {
            s.parse::<ServerAddr>()
                .map_err(|e| NatsError::InvalidAddress(format!("{s}: {e}")))
        })
        .collect()
}

/// Map a [`ConnectSpec`] onto `async-nats` [`ConnectOptions`]. Pure (no IO except
/// reading a `.creds` file), so the auth/TLS wiring is unit-testable.
fn build_options(
    spec: &ConnectSpec,
    tls_builder: &TlsConfigBuilder,
) -> Result<ConnectOptions, CoreError> {
    let mut opts = ConnectOptions::new()
        // 0 = retry without limit (async-nats 0.53), even when the server rejects
        // the credentials: `reconnect_delay` parks the loop in that case.
        .max_reconnects(0)
        .connection_timeout(spec.connect_timeout)
        .ping_interval(spec.ping_interval);

    if let Some(prefix) = &spec.inbox_prefix {
        opts = opts.custom_inbox_prefix(prefix);
    }

    if let Some(name) = &spec.name {
        opts = opts.name(name);
    }
    if spec.no_echo {
        opts = opts.no_echo();
    }

    opts = apply_auth(opts, &spec.auth)?;

    if let Some(tls) = &spec.tls {
        opts = apply_tls(opts, tls, tls_builder)?;
    }

    Ok(opts)
}

fn apply_auth(opts: ConnectOptions, auth: &ResolvedAuth) -> Result<ConnectOptions, NatsError> {
    let opts = match auth {
        ResolvedAuth::None => opts,
        ResolvedAuth::UserPassword { username, password } => {
            opts.user_and_password(username.clone(), password.expose().to_owned())
        }
        ResolvedAuth::Token(token) => opts.token(token.expose().to_owned()),
        ResolvedAuth::Creds { path } => {
            let content = std::fs::read_to_string(path)
                .map_err(|e| NatsError::Auth(format!("read creds {path}: {e}")))?;
            opts.credentials(&content)
                .map_err(|e| NatsError::Auth(e.to_string()))?
        }
        ResolvedAuth::NKey { seed } => opts.nkey(seed.expose().to_owned()),
        ResolvedAuth::Jwt { jwt, seed } => {
            let key_pair = Arc::new(
                nkeys::KeyPair::from_seed(seed.expose())
                    .map_err(|e| NatsError::Auth(format!("invalid nkey seed: {e}")))?,
            );
            opts.jwt(jwt.clone(), move |nonce| {
                let key_pair = Arc::clone(&key_pair);
                async move { key_pair.sign(&nonce).map_err(async_nats::AuthError::new) }
            })
        }
    };
    Ok(opts)
}

/// Apply TLS via the injected builder. The builder's `rustls::ClientConfig` is the
/// single path that covers CA roots, mTLS client cert/key, AND `insecure_skip_verify`
/// (a per-connection dev opt-in resolved inside the builder, not rejected here).
fn apply_tls(
    opts: ConnectOptions,
    tls: &ResolvedTls,
    tls_builder: &TlsConfigBuilder,
) -> Result<ConnectOptions, CoreError> {
    let config = tls_builder(tls)?;
    let mut opts = opts.require_tls(true).tls_client_config(config);
    // The name to verify the certificate against, and to send as SNI, in place
    // of the host in the address.
    if let Some(name) = tls.sni.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        opts = opts.tls_server_name(name);
    }
    Ok(opts)
}

/// Map an `async-nats` `ServerInfo` into the wire DTO.
fn map_server_info(info: &async_nats::ServerInfo) -> ServerInfoDto {
    ServerInfoDto {
        server_id: info.server_id.clone(),
        server_name: info.server_name.clone(),
        version: info.version.clone(),
        proto: i32::from(info.proto),
        host: info.host.clone(),
        port: info.port,
        max_payload: info.max_payload as u64,
        jetstream: info.jetstream,
        auth_required: info.auth_required,
        tls_required: info.tls_required,
        client_id: Some(info.client_id),
        cluster: None,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use ns_core::{DomainError, SecretString};

    use super::*;

    /// A builder that must never be invoked (used when a spec carries no TLS).
    fn unused_tls_builder() -> TlsConfigBuilder {
        Arc::new(|_| unreachable!("TLS builder must not be called when tls is None"))
    }

    fn spec_with(auth: ResolvedAuth, tls: Option<ResolvedTls>) -> ConnectSpec {
        ConnectSpec {
            servers: vec!["nats://127.0.0.1:4222".to_owned()],
            auth,
            tls,
            name: Some("test".to_owned()),
            connect_timeout: Duration::from_secs(5),
            ping_interval: Duration::from_secs(30),
            no_echo: true,
            inbox_prefix: None,
        }
    }

    #[test]
    fn reconnect_delay_matches_async_nats_until_stopped() {
        assert_eq!(reconnect_delay(1, false), Duration::ZERO);
        assert_eq!(reconnect_delay(2, false), Duration::from_millis(2));
        assert_eq!(reconnect_delay(5, false), Duration::from_millis(16));
        assert_eq!(reconnect_delay(500, false), Duration::from_secs(4));
        assert_eq!(reconnect_delay(1, true), PARKED_RECONNECT_DELAY);
    }

    /// A stand-in for nats-server, doing what a real one can't be made to do
    /// on cue. It lets the first login in and closes that connection 100 ms
    /// later, as a config reload does to a user it no longer knows. Every
    /// later login is refused the way nats-server refuses bad credentials,
    /// unless `vanish` is set: then the server is gone after the first login.
    struct FakeServer {
        url: String,
        logins: Arc<AtomicUsize>,
    }

    impl FakeServer {
        async fn start(vanish: bool) -> Self {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};

            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .expect("bind");
            let port = listener.local_addr().expect("local addr").port();
            let logins = Arc::new(AtomicUsize::new(0));
            let seen = logins.clone();
            tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    let info = format!(
                        "INFO {{\"server_id\":\"FAKE\",\"server_name\":\"fake\",\
                         \"version\":\"2.15.3\",\"proto\":1,\"host\":\"127.0.0.1\",\
                         \"port\":{port},\"max_payload\":1048576,\"headers\":true}}\r\n"
                    );
                    // The client answers INFO with CONNECT, then PING.
                    let mut received = Vec::new();
                    let handshake = async {
                        socket.write_all(info.as_bytes()).await?;
                        let mut chunk = [0_u8; 4096];
                        while !received.windows(6).any(|w| w == b"PING\r\n") {
                            let n = socket.read(&mut chunk).await?;
                            if n == 0 {
                                return Err(std::io::ErrorKind::UnexpectedEof.into());
                            }
                            received.extend_from_slice(&chunk[..n]);
                        }
                        Ok::<_, std::io::Error>(())
                    };
                    if handshake.await.is_err() {
                        continue;
                    }
                    if seen.fetch_add(1, Ordering::SeqCst) == 0 {
                        let _ = socket.write_all(b"PONG\r\n").await;
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        if vanish {
                            return; // closes the connection and stops listening
                        }
                    } else {
                        let _ = socket
                            .write_all(b"-ERR 'Authorization Violation'\r\n")
                            .await;
                    }
                }
            });
            Self {
                url: format!("nats://127.0.0.1:{port}"),
                logins,
            }
        }

        async fn connect(&self) -> Arc<dyn NatsClient> {
            let mut spec = spec_with(ResolvedAuth::None, None);
            spec.servers = vec![self.url.clone()];
            AsyncNatsFactory::new(unused_tls_builder())
                .connect(&spec)
                .await
                .expect("connect to the fake server")
        }
    }

    async fn wait_for(
        events: &mut tokio::sync::broadcast::Receiver<ClientEvent>,
        wanted: &ClientEvent,
    ) {
        let found = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                match events.recv().await {
                    Ok(event) if &event == wanted => return,
                    Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                    Err(e) => panic!("client events ended: {e}"),
                }
            }
        })
        .await;
        assert!(found.is_ok(), "no {wanted:?} within 5 s");
    }

    /// Revoked credentials: the client says so and stops trying. Left alone,
    /// async-nats retries for ever, and can land on any other server it has
    /// heard of.
    #[tokio::test(flavor = "multi_thread")]
    async fn rejected_reconnect_is_reported_and_not_retried() {
        let server = FakeServer::start(false).await;
        let client = server.connect().await;
        let mut events = client.events().expect("client events");
        wait_for(&mut events, &ClientEvent::AuthorizationViolation).await;
        // With its own backoff, async-nats would log in about ten more times
        // in this second.
        tokio::time::sleep(Duration::from_secs(1)).await;
        let logins = server.logins.load(Ordering::SeqCst);
        assert!(
            logins <= 4,
            "{logins} logins: the client kept retrying after the rejection"
        );
    }

    /// Disconnecting while the server is down must not wait for it to return:
    /// a flush only completes on a live connection.
    #[tokio::test(flavor = "multi_thread")]
    async fn disconnect_does_not_wait_for_an_unreachable_server() {
        let server = FakeServer::start(true).await;
        let client = server.connect().await;
        let mut events = client.events().expect("client events");
        wait_for(&mut events, &ClientEvent::Disconnected).await;
        let drained = tokio::time::timeout(Duration::from_secs(5), client.drain()).await;
        assert!(drained.is_ok(), "drain waited for the server");
    }

    #[test]
    fn parses_valid_servers() {
        let addrs = parse_servers(&[
            "nats://127.0.0.1:4222".to_owned(),
            "tls://demo.nats.io:4443".to_owned(),
        ])
        .expect("valid");
        assert_eq!(addrs.len(), 2);
    }

    #[test]
    fn empty_servers_error() {
        assert!(parse_servers(&[]).is_err());
    }

    #[test]
    fn build_options_ok_for_each_auth_kind() {
        // None / user-pass / token / nkey all build without error.
        let b = unused_tls_builder();
        build_options(&spec_with(ResolvedAuth::None, None), &b).expect("none");
        build_options(
            &spec_with(
                ResolvedAuth::UserPassword {
                    username: "u".into(),
                    password: SecretString::new("p"),
                },
                None,
            ),
            &b,
        )
        .expect("userpass");
        build_options(
            &spec_with(ResolvedAuth::Token(SecretString::new("tok")), None),
            &b,
        )
        .expect("token");
    }

    /// The profile's SNI name replaces the address's host, for the certificate
    /// check and in the handshake. A blank one changes nothing.
    #[test]
    fn sni_sets_the_name_the_certificate_is_checked_against() {
        let builder: TlsConfigBuilder = Arc::new(|_| {
            #[allow(deprecated)]
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            Ok(rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .expect("protocol versions")
                .with_root_certificates(rustls::RootCertStore::empty())
                .with_no_client_auth())
        });
        let options = |sni: Option<&str>| {
            let tls = ResolvedTls {
                ca_cert_path: None,
                client_cert_path: None,
                client_key_path: None,
                insecure_skip_verify: false,
                sni: sni.map(str::to_owned),
            };
            let spec = spec_with(ResolvedAuth::None, Some(tls));
            format!("{:?}", build_options(&spec, &builder).expect("options"))
        };

        assert!(options(Some("nats.example.com"))
            .contains(r#""tls_server_name": Some("nats.example.com")"#));
        for blank in [None, Some(""), Some("  ")] {
            assert!(
                options(blank).contains(r#""tls_server_name": None"#),
                "{blank:?}"
            );
        }
    }

    #[test]
    fn jwt_with_bad_seed_errors() {
        let err = build_options(
            &spec_with(
                ResolvedAuth::Jwt {
                    jwt: "ey.fake.jwt".into(),
                    seed: SecretString::new("not-a-valid-seed"),
                },
                None,
            ),
            &unused_tls_builder(),
        )
        .expect_err("bad seed must error");
        assert_eq!(err.code(), ns_types::ErrorCode::AuthFailed);
    }

    /// insecure_skip_verify is no longer rejected here: a present `ResolvedTls`
    /// (even the insecure one) is routed to the injected builder, which owns the
    /// verification decision. Proven by observing the builder gets called.
    #[test]
    fn tls_present_invokes_injected_builder() {
        let called = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&called);
        let builder: TlsConfigBuilder = Arc::new(move |_tls| {
            flag.store(true, Ordering::SeqCst);
            Err(NatsError::Unsupported("stub builder".to_owned()).into())
        });
        let tls = ResolvedTls {
            ca_cert_path: None,
            client_cert_path: None,
            client_key_path: None,
            insecure_skip_verify: true,
            sni: None,
        };
        build_options(&spec_with(ResolvedAuth::None, Some(tls)), &builder)
            .expect_err("stub builder returns an error");
        assert!(
            called.load(Ordering::SeqCst),
            "the injected TLS builder must be invoked (insecure is not short-circuited)"
        );
    }

    #[test]
    fn maps_server_info_from_json() {
        let json = r#"{
            "server_id":"NAABC","server_name":"n1","version":"2.10.25","go":"go1.22",
            "host":"0.0.0.0","port":4222,"headers":true,"max_payload":1048576,
            "proto":1,"client_id":7,"auth_required":false,"tls_required":false,
            "jetstream":true,"client_ip":"127.0.0.1"
        }"#;
        let info: async_nats::ServerInfo = serde_json::from_str(json).expect("parse ServerInfo");
        let dto = map_server_info(&info);
        assert_eq!(dto.server_id, "NAABC");
        assert_eq!(dto.port, 4222);
        assert_eq!(dto.max_payload, 1_048_576);
        assert!(dto.jetstream);
        assert_eq!(dto.client_id, Some(7));
    }

    /// End-to-end: dial a real server. Ignored by default; run with a local
    /// `nats-server` on 127.0.0.1:4222 via `cargo test -p ns-nats -- --ignored`.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_connect_to_local_server() {
        let client = AsyncNatsFactory::new(unused_tls_builder())
            .connect(&spec_with(ResolvedAuth::None, None))
            .await
            .expect("connect to local nats-server");
        let info = client.server_info().await.expect("server info");
        assert!(!info.version.is_empty(), "server reported a version");
        let rtt = client.rtt().await.expect("rtt");
        assert!(rtt.as_millis() < 5_000, "rtt is sane");
        client.drain().await.expect("drain");
    }

    /// End-to-end publish -> subscribe roundtrip against a live server.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server on 127.0.0.1:4222"]
    async fn live_pub_sub_roundtrip() {
        // no_echo must be false so a same-connection publish echoes back to the sub.
        let spec = ConnectSpec {
            servers: vec!["nats://127.0.0.1:4222".to_owned()],
            auth: ResolvedAuth::None,
            tls: None,
            name: Some("pubsub-test".to_owned()),
            connect_timeout: Duration::from_secs(5),
            ping_interval: Duration::from_secs(30),
            no_echo: false,
            inbox_prefix: None,
        };
        let client = AsyncNatsFactory::new(unused_tls_builder())
            .connect(&spec)
            .await
            .expect("connect");
        let mut sub = client
            .subscribe("ns.studio.test", None)
            .await
            .expect("subscribe");
        client.flush().await.expect("flush sub"); // ensure SUB reaches the server
        tokio::time::sleep(Duration::from_millis(100)).await;

        client
            .publish(OutgoingMessage::new(
                "ns.studio.test",
                b"hello nats".to_vec(),
            ))
            .await
            .expect("publish");
        client.flush().await.expect("flush");

        let msg = tokio::time::timeout(Duration::from_secs(2), sub.next())
            .await
            .expect("no timeout")
            .expect("a message");
        assert_eq!(msg.subject, "ns.studio.test");
        assert_eq!(msg.payload, b"hello nats");
        sub.unsubscribe().await.expect("unsubscribe");
    }

    /// The Services page discovers micro-services by scatter-gather: subscribe
    /// to a private inbox, publish `$SRV.PING` carrying that inbox as its reply
    /// subject, then collect whatever answers within a short window. This is
    /// that exact flow against a live server.
    ///
    /// Needs a running micro-service as well as a server:
    ///     nats micro serve demo-svc
    ///     cargo test -p ns-nats live_srv_ping -- --ignored --nocapture
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a local nats-server AND `nats micro serve demo-svc`"]
    async fn live_srv_ping_scatter_gather_reaches_a_micro_service() {
        let spec = ConnectSpec {
            servers: vec!["nats://127.0.0.1:4222".to_owned()],
            auth: ResolvedAuth::None,
            tls: None,
            name: Some("srv-scan-test".to_owned()),
            connect_timeout: Duration::from_secs(5),
            ping_interval: Duration::from_secs(30),
            no_echo: false,
            inbox_prefix: None,
        };
        let client = AsyncNatsFactory::new(unused_tls_builder())
            .connect(&spec)
            .await
            .expect("connect");

        let inbox = format!(
            "_INBOX.svc.test.{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let mut sub = client
            .subscribe(&inbox, None)
            .await
            .expect("subscribe inbox");
        // The publish below must not overtake the SUB — this is the flush that
        // `PubSubService::open_subscription` now performs for every caller.
        client.flush().await.expect("flush the inbox SUB");

        let mut ping = OutgoingMessage::new("$SRV.PING", Vec::new());
        ping.reply = Some(inbox.clone());
        client.publish(ping).await.expect("publish $SRV.PING");
        client.flush().await.expect("flush the request");

        let reply = tokio::time::timeout(Duration::from_secs(3), sub.next())
            .await
            .expect("a micro-service answered $SRV.PING within 3s")
            .expect("the reply carries a message");

        let body: serde_json::Value =
            serde_json::from_slice(&reply.payload).expect("PING replies are JSON");
        assert!(
            body.get("name").and_then(|v| v.as_str()).is_some(),
            "a $SRV.PING reply names its service: {body}"
        );
        assert_eq!(reply.subject, inbox, "the reply lands on our inbox");
    }
}
