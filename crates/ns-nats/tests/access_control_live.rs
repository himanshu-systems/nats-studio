//! Live access-control tests (ADR-0023 §4) against the dev broker in
//! `deploy/nats` (`docker compose up -d` there), whose `accounts.conf` defines
//! one fixture user per case. Ignored by default:
//!
//!     cargo test -p ns-nats --test access_control_live -- --ignored --test-threads=1

use std::sync::Arc;
use std::time::{Duration, Instant};

use ns_core::{
    ConnectSpec, CoreError, DomainError, NatsClient, NatsClientFactory, OutgoingMessage,
    ResolvedAuth, SecretString,
};
use ns_nats::AsyncNatsFactory;
use ns_types::{ErrorCode, StreamConfigDto, StreamDiscard, StreamRetention, StreamStorage};

const SERVER: &str = "nats://127.0.0.1:4222";

fn factory() -> AsyncNatsFactory {
    AsyncNatsFactory::new(Arc::new(|_| unreachable!("no TLS in these tests")))
}

fn spec(server: &str, user: &str, password: &str, inbox_prefix: Option<&str>) -> ConnectSpec {
    ConnectSpec {
        servers: vec![server.to_owned()],
        auth: ResolvedAuth::UserPassword {
            username: user.to_owned(),
            password: SecretString::new(password),
        },
        tls: None,
        name: Some("access-control-live".to_owned()),
        connect_timeout: Duration::from_secs(3),
        ping_interval: Duration::from_secs(30),
        no_echo: false,
        inbox_prefix: inbox_prefix.map(str::to_owned),
    }
}

async fn login(user: &str) -> Arc<dyn NatsClient> {
    factory()
        .connect(&spec(SERVER, user, user, None))
        .await
        .unwrap_or_else(|e| panic!("connect as {user}: {e}"))
}

fn assert_denied(err: &CoreError, names: &str) {
    assert_eq!(err.code(), ErrorCode::PermissionDenied, "{err}");
    assert!(err.to_string().contains(names), "{err} should name {names}");
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn wrong_password_is_auth_failed_at_once() {
    let started = Instant::now();
    let err = factory()
        .connect(&spec(SERVER, "app", "wrong", None))
        .await
        .err()
        .expect("must fail");
    assert_eq!(err.code(), ErrorCode::AuthFailed, "{err}");
    assert!(!err.retriable());
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn unreachable_server_is_not_called_a_timeout() {
    let err = factory()
        .connect(&spec("nats://127.0.0.1:1", "app", "app", None))
        .await
        .err()
        .expect("must fail");
    assert_eq!(err.code(), ErrorCode::Io, "{err}");
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn limited_jetstream_call_is_denied_within_a_second() {
    let client = login("limited").await;
    let js = client.jetstream().await.unwrap();
    let started = Instant::now();
    let err = js
        .account_info()
        .await
        .expect_err("limited may not use JetStream");
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "{:?}",
        started.elapsed()
    );
    assert_denied(&err, "$JS.API.INFO");
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn readonly_denied_create_does_not_fail_a_list_beside_it() {
    let client = login("readonly").await;
    let js = client.jetstream().await.unwrap();
    let config = StreamConfigDto {
        name: "ACL_DENIED".into(),
        subjects: vec!["acl.denied.>".into()],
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
    };
    let (listed, created) = tokio::join!(js.list_streams(), js.create_stream(config));
    listed.expect("readonly may list streams");
    assert_denied(
        &created.expect_err("readonly may not create"),
        "STREAM.CREATE.ACL_DENIED",
    );
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn denylist_subscription_and_publish_are_refused() {
    let client = login("denylist").await;

    let mut sub = client.subscribe("secret.>", None).await.unwrap();
    client.flush().await.unwrap();
    let ended = tokio::time::timeout(Duration::from_secs(2), sub.next())
        .await
        .expect("the refused subscription ends");
    assert!(ended.is_none());
    assert_denied(&sub.take_error().expect("with a reason"), "secret.>");

    let window = Duration::from_millis(500);
    let err = client
        .publish_confirmed(OutgoingMessage::new("secret.x", b"x".to_vec()), window)
        .await
        .expect_err("secret.x is denied");
    assert_denied(&err, "secret.x");
    client
        .publish_confirmed(OutgoingMessage::new("demo.ok", b"x".to_vec()), window)
        .await
        .expect("demo.ok is allowed");
}

#[tokio::test]
#[ignore = "needs the deploy/nats broker"]
async fn teaminbox_needs_its_inbox_prefix() {
    let request = || OutgoingMessage::new("$SYS.REQ.USER.INFO", Vec::new());

    let default = login("teaminbox").await;
    let started = Instant::now();
    let err = default
        .request(request(), Duration::from_secs(5))
        .await
        .expect_err("replies cannot reach _INBOX");
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "{:?}",
        started.elapsed()
    );
    assert_denied(&err, "inbox prefix");

    let team = factory()
        .connect(&spec(SERVER, "teaminbox", "teaminbox", Some("_INBOX_team")))
        .await
        .unwrap();
    let reply = team
        .request(request(), Duration::from_secs(2))
        .await
        .expect("works with the team prefix");
    let body: serde_json::Value = serde_json::from_slice(&reply.payload).unwrap();
    assert_eq!(body["data"]["user"], "teaminbox");
}

/// Restart the broker while this runs (`docker restart nats-studio`); the
/// client must report the drop and the recovery, and keep working after.
#[tokio::test]
#[ignore = "needs the deploy/nats broker and a restart during the test"]
async fn reconnect_is_reported_and_recovers() {
    use ns_core::ClientEvent;
    let client = login("app").await;
    let mut events = client.events().expect("the adapter reports events");
    let mut seen = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(40);
    while !(seen.contains(&ClientEvent::Disconnected)
        && seen.last() == Some(&ClientEvent::Connected))
    {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, events.recv()).await {
            Ok(Ok(event)) => seen.push(event),
            other => panic!("no reconnect seen ({other:?}); events so far: {seen:?}"),
        }
    }
    client
        .request(
            OutgoingMessage::new("$SYS.REQ.USER.INFO", Vec::new()),
            Duration::from_secs(2),
        )
        .await
        .expect("requests work after the reconnect");
}
