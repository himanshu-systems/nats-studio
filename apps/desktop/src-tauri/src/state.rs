//! The application composition root: build `AppState` by constructing the
//! concrete adapters and injecting them (as `ns-core` ports) into the services.
//! This is the ONLY place infrastructure is wired to the domain.

use std::sync::Arc;
use std::time::Instant;

use anyhow::{Context, Result};
use ns_connection::ConnectionService;
use ns_core::{
    BacklogRegistry, CancellationRegistry, Clock, ConnectionProfileRepo, NatsClientFactory,
    NatsClientProvider, SecretStore, SystemClock,
};
use ns_event::EventBus;
use ns_jetstream::JetStreamService;
use ns_monitor::MonitorService;
use ns_nats::AsyncNatsFactory;
use ns_pubsub::PubSubService;
use ns_security::KeyringSecretStore;
use ns_storage::{Db, SqliteConnectionProfileRepo, SqliteSavedRequestRepo, SqliteSettingsRepo};
use ns_telemetry::LogStore;
use tauri::{AppHandle, Manager, Runtime};

/// Shared, thread-safe application state stored in Tauri's managed state.
pub struct AppState {
    pub connections: Arc<ConnectionService>,
    pub pubsub: Arc<PubSubService>,
    pub jetstream: Arc<JetStreamService>,
    pub monitor: Arc<MonitorService>,
    pub settings_repo: Arc<SqliteSettingsRepo>,
    pub saved_requests: Arc<SqliteSavedRequestRepo>,
    pub events: EventBus,
    pub log_store: LogStore,
    /// Cancellation tokens for active subscription streams, keyed by subscription id.
    pub subscriptions: Arc<CancellationRegistry>,
    /// How far behind the UI is on each subscription.
    pub backlogs: Arc<BacklogRegistry>,
    pub started_at: Instant,
}

/// Construct every adapter and assemble the service registry.
pub async fn build_state<R: Runtime>(app: &AppHandle<R>, log_store: LogStore) -> Result<AppState> {
    let data_dir = app.path().app_data_dir().context("resolve app data dir")?;
    tokio::fs::create_dir_all(&data_dir)
        .await
        .context("create app data dir")?;

    let db = Db::open(data_dir.join("studio.db"))
        .await
        .context("open storage database")?;

    let profile_repo: Arc<dyn ConnectionProfileRepo> =
        Arc::new(SqliteConnectionProfileRepo::new(db.clone()));
    let saved_requests = Arc::new(SqliteSavedRequestRepo::new(db.clone()));
    let settings_repo = Arc::new(SqliteSettingsRepo::new(db));
    let secrets: Arc<dyn SecretStore> = Arc::new(KeyringSecretStore::new());
    // Inject the rustls ClientConfig builder from ns-security (composition root
    // owns this cross-adapter wiring so ns-nats needn't depend on ns-security).
    let factory: Arc<dyn NatsClientFactory> = Arc::new(AsyncNatsFactory::new(Arc::new(|tls| {
        ns_security::client_config(tls).map_err(Into::into)
    })));
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let events = EventBus::new();

    let connections = Arc::new(ConnectionService::new(
        profile_repo,
        secrets,
        factory,
        Arc::new(events.clone()),
        Arc::clone(&clock),
    ));

    // The connection registry is also the NatsClientProvider for feature services.
    let provider: Arc<dyn NatsClientProvider> =
        Arc::clone(&connections) as Arc<dyn NatsClientProvider>;
    let jetstream = Arc::new(JetStreamService::new(
        Arc::clone(&connections) as Arc<dyn NatsClientProvider>
    ));
    let pubsub = Arc::new(PubSubService::new(provider, clock));
    let monitor = Arc::new(MonitorService::new());

    Ok(AppState {
        connections,
        pubsub,
        jetstream,
        monitor,
        settings_repo,
        saved_requests,
        events,
        log_store,
        subscriptions: Arc::new(CancellationRegistry::new()),
        backlogs: Arc::new(BacklogRegistry::new()),
        started_at: Instant::now(),
    })
}
