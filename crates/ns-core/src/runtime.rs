//! Cancellation and background-task bookkeeping (spine ADR-0018).
//!
//! - [`CancellationRegistry`] maps a UI-facing id (subscription/session) to a
//!   `CancellationToken` so a `*_cancel` command can trip the right stream.
//! - [`TaskRegistry`] tracks spawned tokio tasks so they can be aborted on
//!   shutdown or when their owning connection goes away.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::task::AbortHandle;
use tokio_util::sync::CancellationToken;

/// Registry of cancellation tokens keyed by the id returned to the UI.
#[derive(Default)]
pub struct CancellationRegistry {
    inner: Mutex<HashMap<String, CancellationToken>>,
}

impl CancellationRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a fresh token under `id` and return a clone for the worker to poll.
    pub fn register(&self, id: impl Into<String>) -> CancellationToken {
        let token = CancellationToken::new();
        self.inner
            .lock()
            .expect("cancellation registry poisoned")
            .insert(id.into(), token.clone());
        token
    }

    /// Cancel and drop the token for `id`. Returns `true` if one was present.
    pub fn cancel(&self, id: &str) -> bool {
        let removed = self
            .inner
            .lock()
            .expect("cancellation registry poisoned")
            .remove(id);
        if let Some(token) = removed {
            token.cancel();
            true
        } else {
            false
        }
    }

    /// Drop the token for `id` without cancelling (the worker finished cleanly).
    pub fn remove(&self, id: &str) {
        self.inner
            .lock()
            .expect("cancellation registry poisoned")
            .remove(id);
    }

    /// Cancel every outstanding token (shutdown).
    pub fn cancel_all(&self) {
        let drained: Vec<_> = self
            .inner
            .lock()
            .expect("cancellation registry poisoned")
            .drain()
            .map(|(_, token)| token)
            .collect();
        for token in drained {
            token.cancel();
        }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .expect("cancellation registry poisoned")
            .len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// What a subscription has sent to the UI and not yet had confirmed. The sender
/// skips messages while too much is outstanding, so a window that falls behind
/// can't make the backend hold an ever-growing queue of them.
#[derive(Debug, Default)]
pub struct Backlog {
    messages: AtomicU64,
    bytes: AtomicU64,
    skipped: AtomicU64,
}

impl Backlog {
    pub const MAX_MESSAGES: u64 = 5_000;
    pub const MAX_BYTES: u64 = 16 * 1024 * 1024;

    /// Count a message about to be sent, unless the window is too far behind.
    /// A message larger than the limit still goes when nothing is waiting.
    pub fn try_add(&self, bytes: u64) -> bool {
        if self.messages.load(Ordering::Relaxed) >= Self::MAX_MESSAGES
            || self.bytes.load(Ordering::Relaxed) >= Self::MAX_BYTES
        {
            self.skipped.fetch_add(1, Ordering::Relaxed);
            return false;
        }
        self.messages.fetch_add(1, Ordering::Relaxed);
        self.bytes.fetch_add(bytes, Ordering::Relaxed);
        true
    }

    /// How many were turned away since this was last asked, if any.
    pub fn take_skipped(&self) -> Option<u64> {
        Some(self.skipped.swap(0, Ordering::Relaxed)).filter(|&n| n > 0)
    }

    /// The UI has received this much.
    pub fn confirm(&self, messages: u64, bytes: u64) {
        let less = |counter: &AtomicU64, by: u64| {
            let _ = counter.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |now| {
                Some(now.saturating_sub(by))
            });
        };
        less(&self.messages, messages);
        less(&self.bytes, bytes);
    }
}

/// The [`Backlog`] of each live subscription, by the id returned to the UI.
#[derive(Default)]
pub struct BacklogRegistry {
    inner: Mutex<HashMap<String, Arc<Backlog>>>,
}

impl BacklogRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, id: impl Into<String>) -> Arc<Backlog> {
        let backlog = Arc::new(Backlog::default());
        self.inner
            .lock()
            .expect("backlog registry poisoned")
            .insert(id.into(), backlog.clone());
        backlog
    }

    #[must_use]
    pub fn get(&self, id: &str) -> Option<Arc<Backlog>> {
        self.inner
            .lock()
            .expect("backlog registry poisoned")
            .get(id)
            .cloned()
    }

    pub fn remove(&self, id: &str) {
        self.inner
            .lock()
            .expect("backlog registry poisoned")
            .remove(id);
    }
}

/// Registry of abort handles for tracked background tasks.
#[derive(Default)]
pub struct TaskRegistry {
    inner: Mutex<HashMap<String, AbortHandle>>,
}

impl TaskRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Track a task's abort handle under `id`.
    pub fn track(&self, id: impl Into<String>, handle: AbortHandle) {
        self.inner
            .lock()
            .expect("task registry poisoned")
            .insert(id.into(), handle);
    }

    /// Abort and forget the task registered under `id`.
    pub fn abort(&self, id: &str) {
        if let Some(handle) = self
            .inner
            .lock()
            .expect("task registry poisoned")
            .remove(id)
        {
            handle.abort();
        }
    }

    /// Abort every tracked task (shutdown).
    pub fn abort_all(&self) {
        let drained: Vec<_> = self
            .inner
            .lock()
            .expect("task registry poisoned")
            .drain()
            .map(|(_, handle)| handle)
            .collect();
        for handle in drained {
            handle.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_registry_cancels_by_id() {
        let reg = CancellationRegistry::new();
        let token = reg.register("sub-1");
        assert_eq!(reg.len(), 1);
        assert!(!token.is_cancelled());
        assert!(reg.cancel("sub-1"));
        assert!(token.is_cancelled());
        assert!(reg.is_empty());
        assert!(!reg.cancel("sub-1")); // already gone
    }

    #[tokio::test]
    async fn task_registry_aborts() {
        let reg = TaskRegistry::new();
        let handle = tokio::spawn(async {
            std::future::pending::<()>().await;
        });
        reg.track("job-1", handle.abort_handle());
        reg.abort("job-1");
        // The joined task should report cancellation.
        assert!(handle.await.unwrap_err().is_cancelled());
    }

    #[test]
    fn a_backlog_stops_accepting_until_the_ui_catches_up() {
        let backlog = Backlog::default();
        assert!(
            backlog.try_add(Backlog::MAX_BYTES + 1),
            "one big message always goes"
        );
        assert_eq!(backlog.take_skipped(), None);
        assert!(!backlog.try_add(1));
        assert!(!backlog.try_add(1));
        assert_eq!(backlog.take_skipped(), Some(2));
        assert_eq!(backlog.take_skipped(), None);
        backlog.confirm(1, Backlog::MAX_BYTES + 1);
        for _ in 0..Backlog::MAX_MESSAGES {
            assert!(backlog.try_add(1));
        }
        assert!(!backlog.try_add(1));
        // Confirming more than was sent must not wrap round.
        backlog.confirm(u64::MAX, u64::MAX);
        assert!(backlog.try_add(1));
    }
}
