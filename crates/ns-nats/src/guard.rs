//! Failing denied operations at once (ADR-0023 §2.3).
//!
//! The server answers a refused publish or subscribe with an asynchronous
//! `-ERR 'Permissions Violation …'` and nothing else, so a denied request would
//! otherwise wait for its whole timeout. The [`Guard`] keeps a registry of the
//! operations in flight and what subjects each may touch. The client's event
//! callback hands every event to [`Guard::handle`], which attributes a violation
//! **by exact subject** to the operations that declared it, never by timing, so
//! a denied call cannot fail an unrelated allowed one running beside it.

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use async_nats::{ClientError, Event, ServerError};
use ns_core::{subject_matches, ClientEvent, CoreError, ErrorCode, PermissionViolation};
use ns_types::PermissionOperation;
use tokio::sync::{broadcast, oneshot};

use crate::violation::{parse_violation, ParsedViolation};

/// Capacity of the outward event stream; a lagging listener loses old events.
const EVENT_CAPACITY: usize = 256;

/// What a registered operation watches for.
enum Watch {
    /// Publishes to any subject matching one of these patterns (a JetStream
    /// call's API subjects, a request's subject, a core publish).
    Publish(Vec<String>),
    /// A subscription on exactly this subject and queue group.
    Subscribe {
        subject: String,
        queue: Option<String>,
    },
}

struct Pending {
    id: u64,
    watch: Watch,
    /// Waits for a reply on the inbox, so a blocked inbox fails it too.
    needs_inbox: bool,
    tx: Option<oneshot::Sender<ParsedViolation>>,
}

struct Inner {
    inbox_prefix: String,
    pending: Mutex<Vec<Pending>>,
    next_id: AtomicU64,
    /// The inbox subscription the server refused, until the next reconnect.
    inbox_blocked: Mutex<Option<String>>,
    /// Set when the server rejected the credentials or the app let go of the
    /// client: reconnect attempts are then parked (see `client::reconnect_delay`).
    stopped: AtomicBool,
    events: broadcast::Sender<ClientEvent>,
}

/// Shared between the client, its JetStream handle and the event callback.
#[derive(Clone)]
pub(crate) struct Guard {
    inner: Arc<Inner>,
}

/// Removes its operation from the registry when dropped.
pub(crate) struct Registration {
    guard: Guard,
    id: u64,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.guard.lock_pending().retain(|p| p.id != self.id);
    }
}

impl Guard {
    pub(crate) fn new(inbox_prefix: Option<&str>) -> Self {
        let (events, _) = broadcast::channel(EVENT_CAPACITY);
        Self {
            inner: Arc::new(Inner {
                inbox_prefix: inbox_prefix.unwrap_or("_INBOX").to_owned(),
                pending: Mutex::new(Vec::new()),
                next_id: AtomicU64::new(1),
                inbox_blocked: Mutex::new(None),
                stopped: AtomicBool::new(false),
                events,
            }),
        }
    }

    /// Stop reconnecting: async-nats has no way to end its reconnect loop, so the
    /// loop is parked instead. Without this, rejected credentials would be
    /// retried every few seconds until the app quits.
    pub(crate) fn stop(&self) {
        self.inner.stopped.store(true, Ordering::Relaxed);
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.inner.stopped.load(Ordering::Relaxed)
    }

    pub(crate) fn subscribe_events(&self) -> broadcast::Receiver<ClientEvent> {
        self.inner.events.subscribe()
    }

    fn lock_pending(&self) -> std::sync::MutexGuard<'_, Vec<Pending>> {
        // A panic while holding the lock leaves only a plain Vec behind.
        self.inner
            .pending
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn blocked_inbox(&self) -> Option<String> {
        self.inner
            .inbox_blocked
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn set_blocked_inbox(&self, value: Option<String>) {
        *self
            .inner
            .inbox_blocked
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = value;
    }

    fn register(
        &self,
        watch: Watch,
        needs_inbox: bool,
    ) -> (Registration, oneshot::Receiver<ParsedViolation>) {
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.lock_pending().push(Pending {
            id,
            watch,
            needs_inbox,
            tx: Some(tx),
        });
        (
            Registration {
                guard: self.clone(),
                id,
            },
            rx,
        )
    }

    /// Run a call that publishes to `patterns` and waits for a reply on the
    /// inbox. It ends with `PERMISSION_DENIED` as soon as the server refuses one
    /// of those subjects or the inbox; otherwise it is the call's own result.
    pub(crate) async fn run<T, F>(&self, patterns: Vec<String>, call: F) -> Result<T, CoreError>
    where
        F: Future<Output = Result<T, CoreError>>,
    {
        if let Some(inbox) = self.blocked_inbox() {
            return Err(inbox_denied(&inbox));
        }
        let (registration, denied) = self.register(Watch::Publish(patterns), true);
        tokio::pin!(call);
        let result = tokio::select! {
            biased;
            result = &mut call => result,
            Ok(violation) = denied => Err(self.denial(&violation)),
        };
        drop(registration);
        result
    }

    /// Watch a subscription: the receiver fires if the server refuses it.
    pub(crate) fn watch_subscription(
        &self,
        subject: &str,
        queue: Option<&str>,
    ) -> (Registration, oneshot::Receiver<ParsedViolation>) {
        self.register(
            Watch::Subscribe {
                subject: subject.to_owned(),
                queue: queue.map(str::to_owned),
            },
            false,
        )
    }

    /// Watch core publishes to `subject` (no reply expected).
    pub(crate) fn watch_publish(
        &self,
        subject: &str,
    ) -> (Registration, oneshot::Receiver<ParsedViolation>) {
        self.register(Watch::Publish(vec![subject.to_owned()]), false)
    }

    /// The error for a violation that ended a registered operation.
    pub(crate) fn denial(&self, violation: &ParsedViolation) -> CoreError {
        if self.is_inbox(violation) {
            return inbox_denied(&violation.subject);
        }
        let what = match violation.operation {
            PermissionOperation::Publish => "publish to",
            PermissionOperation::Subscribe => "subscription to",
            PermissionOperation::PublishReply => "the reply subject",
        };
        let queue = violation
            .queue
            .as_deref()
            .map(|q| format!(" in queue group \"{q}\""))
            .unwrap_or_default();
        CoreError::coded(
            ErrorCode::PermissionDenied,
            format!(
                "permission denied: the server refused {what} \"{}\"{queue}",
                violation.subject
            ),
            false,
        )
    }

    fn is_inbox(&self, violation: &ParsedViolation) -> bool {
        violation.operation == PermissionOperation::Subscribe
            && violation
                .subject
                .strip_prefix(self.inner.inbox_prefix.as_str())
                .is_some_and(|rest| rest.starts_with('.'))
    }

    /// Fail every registered operation the violation names; true if any.
    fn attribute(&self, violation: &ParsedViolation) -> bool {
        let inbox = self.is_inbox(violation);
        if inbox {
            self.set_blocked_inbox(Some(violation.subject.clone()));
        }
        let mut attributed = false;
        for pending in self.lock_pending().iter_mut() {
            let hit = match (&pending.watch, violation.operation) {
                _ if inbox => pending.needs_inbox,
                (Watch::Publish(patterns), PermissionOperation::Publish) => patterns
                    .iter()
                    .any(|p| subject_matches(p, &violation.subject)),
                (Watch::Subscribe { subject, queue }, PermissionOperation::Subscribe) => {
                    *subject == violation.subject && *queue == violation.queue
                }
                _ => false,
            };
            if hit {
                if let Some(tx) = pending.tx.take() {
                    attributed |= tx.send(violation.clone()).is_ok();
                }
            }
        }
        attributed
    }

    /// Translate a library event, attribute violations, and broadcast it.
    pub(crate) fn handle(&self, event: Event) {
        let out = match event {
            Event::Connected => {
                // A new connection gets a new inbox subscription.
                self.set_blocked_inbox(None);
                self.inner.stopped.store(false, Ordering::Relaxed);
                ClientEvent::Connected
            }
            Event::Disconnected => ClientEvent::Disconnected,
            Event::Closed => ClientEvent::Closed,
            Event::LameDuckMode => ClientEvent::LameDuckMode,
            Event::Draining => return,
            Event::SlowConsumer(sid) | Event::ServerError(ServerError::SlowConsumer(sid)) => {
                ClientEvent::SlowConsumer(sid)
            }
            // While connected (e.g. access revoked by a config reload) the server
            // says so; while reconnecting, async-nats reports the rejected attempt
            // as a client error and would retry it forever.
            Event::ServerError(ServerError::AuthorizationViolation) => {
                self.stop();
                ClientEvent::AuthorizationViolation
            }
            Event::ClientError(ClientError::Other(text)) if credentials_rejected(&text) => {
                self.stop();
                ClientEvent::AuthorizationViolation
            }
            Event::ServerError(ServerError::Other(text)) => match parse_violation(&text) {
                Some(violation) => {
                    let attributed = self.attribute(&violation);
                    ClientEvent::PermissionViolation(PermissionViolation {
                        operation: violation.operation,
                        subject: violation.subject,
                        queue: violation.queue,
                        attributed,
                    })
                }
                None => ClientEvent::ServerError(text),
            },
            Event::ClientError(err) => ClientEvent::ClientError(err.to_string()),
        };
        // No listener is fine: the event is still reflected in call results.
        let _ = self.inner.events.send(out);
    }
}

/// async-nats 0.53 reports a rejected reconnect as `ClientError::Other` with
/// the error kind's text: "authorization violation" (bad credentials) or
/// "failed signing nonce" (the NKey/JWT signature step).
fn credentials_rejected(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    text.contains("authorization violation") || text.contains("failed signing nonce")
}

fn inbox_denied(inbox_subject: &str) -> CoreError {
    CoreError::coded(
        ErrorCode::PermissionDenied,
        format!(
            "permission denied: this user may not subscribe to \"{inbox_subject}\", so no reply \
             can reach it. Set an inbox prefix the user may subscribe to in the connection profile."
        ),
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use ns_core::DomainError;
    use std::time::Duration;

    fn violation(text: &str) -> Event {
        Event::ServerError(ServerError::Other(text.to_owned()))
    }

    async fn never<T>() -> Result<T, CoreError> {
        std::future::pending().await
    }

    #[tokio::test]
    async fn denied_call_fails_and_names_the_subject() {
        let guard = Guard::new(None);
        let g = guard.clone();
        let call = tokio::spawn(async move {
            g.run::<(), _>(vec!["$JS.API.STREAM.CREATE.X".into()], never())
                .await
        });
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(10)).await;
        guard.handle(violation(
            r#"Permissions Violation for Publish to "$JS.API.STREAM.CREATE.X""#,
        ));
        let err = call.await.unwrap().unwrap_err();
        assert_eq!(err.code(), ErrorCode::PermissionDenied);
        assert!(err.to_string().contains("$JS.API.STREAM.CREATE.X"), "{err}");
    }

    #[tokio::test]
    async fn unrelated_violation_fails_nothing_and_is_reported_unattributed() {
        let guard = Guard::new(None);
        let mut events = guard.subscribe_events();
        let g = guard.clone();
        let (release_tx, release_rx) = oneshot::channel::<()>();
        let list = tokio::spawn(async move {
            g.run(vec!["$JS.API.STREAM.LIST".into()], async move {
                release_rx.await.ok();
                Ok::<_, CoreError>("listed")
            })
            .await
        });
        tokio::time::sleep(Duration::from_millis(10)).await;
        guard.handle(violation(
            r#"Permissions Violation for Publish to "$JS.API.STREAM.CREATE.X""#,
        ));
        release_tx.send(()).unwrap();
        assert_eq!(list.await.unwrap().unwrap(), "listed");
        match events.recv().await.unwrap() {
            ClientEvent::PermissionViolation(v) => assert!(!v.attributed),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[tokio::test]
    async fn blocked_inbox_fails_in_flight_and_later_calls_until_reconnect() {
        let guard = Guard::new(Some("_INBOX"));
        let g = guard.clone();
        let call =
            tokio::spawn(async move { g.run::<(), _>(vec!["svc.echo".into()], never()).await });
        tokio::time::sleep(Duration::from_millis(10)).await;
        guard.handle(violation(
            r#"Permissions Violation for Subscription to "_INBOX.abc.*""#,
        ));
        let err = call.await.unwrap().unwrap_err();
        assert!(err.to_string().contains("inbox prefix"), "{err}");

        let again = guard.run(vec!["x".into()], async { Ok(1) }).await;
        assert_eq!(again.unwrap_err().code(), ErrorCode::PermissionDenied);

        guard.handle(Event::Connected);
        assert_eq!(
            guard.run(vec!["x".into()], async { Ok(1) }).await.unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn custom_prefix_is_not_confused_with_the_default() {
        let guard = Guard::new(Some("_INBOX_team"));
        guard.handle(violation(
            r#"Permissions Violation for Subscription to "_INBOX.abc.*""#,
        ));
        assert!(guard.run(vec!["x".into()], async { Ok(1) }).await.is_ok());
    }

    #[tokio::test]
    async fn subscription_watch_matches_subject_and_queue_exactly() {
        let guard = Guard::new(None);
        let (_plain, mut plain_rx) = guard.watch_subscription("secret.q", None);
        let (_queued, queued_rx) = guard.watch_subscription("secret.q", Some("workers"));
        guard.handle(violation(
            r#"Permissions Violation for Subscription to "secret.q" using queue "workers""#,
        ));
        let hit = queued_rx.await.unwrap();
        assert_eq!(hit.queue.as_deref(), Some("workers"));
        assert!(plain_rx.try_recv().is_err());
    }

    #[tokio::test]
    async fn rejected_credentials_stop_reconnecting_until_connected_again() {
        let guard = Guard::new(None);
        let mut events = guard.subscribe_events();
        // How async-nats reports a reconnect the server refused.
        guard.handle(Event::ClientError(ClientError::Other(
            "authorization violation".to_owned(),
        )));
        assert!(guard.is_stopped());
        assert_eq!(
            events.recv().await.unwrap(),
            ClientEvent::AuthorizationViolation
        );
        guard.handle(Event::Connected);
        assert!(!guard.is_stopped());
        // An ordinary I/O failure while reconnecting is not a rejection.
        guard.handle(Event::ClientError(ClientError::Other(
            "IO error".to_owned(),
        )));
        assert!(!guard.is_stopped());
    }

    #[tokio::test]
    async fn finished_operations_leave_the_registry() {
        let guard = Guard::new(None);
        guard
            .run(vec!["a".into()], async { Ok::<_, CoreError>(()) })
            .await
            .unwrap();
        {
            let _watch = guard.watch_publish("b");
        }
        assert!(guard.lock_pending().is_empty());
    }
}
