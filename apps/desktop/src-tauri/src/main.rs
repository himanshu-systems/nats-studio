//! nats-studio — the desktop application (composition root).
//!
//! Boots telemetry, builds the `AppState` service registry (adapters injected
//! into services), starts the bus->WebView `EventBridge`, and registers the
//! command surface. See docs/architecture/implementation-roadmap.md (Phase 1).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// The gnu (MinGW) dev toolchain emits a benign ".rsrc merge failure: multiple
// non-default manifests" linker warning (tauri embeds a manifest + MinGW's
// default). It does not occur under the MSVC target used for release bundles.
#![allow(linker_messages)]

#[cfg(test)]
mod access_table;
mod commands;
mod recovery;
mod state;

use tauri::webview::PageLoadEvent;
use tauri::Manager;

/// A desktop app doesn't zoom like a web page. WebKitGTK zooms on a touchpad
/// pinch and on Ctrl+scroll by itself, before the page sees anything, so stop
/// those events at the widget, and put the zoom back if anything else changes it.
/// (Ctrl +/-/0 are handled in the page, for every platform.)
#[cfg(target_os = "linux")]
fn no_page_zoom(webview: &webkit2gtk::WebView) {
    use gtk::gdk::{EventType, ModifierType};
    use gtk::glib::Propagation;
    use gtk::prelude::WidgetExt;
    use webkit2gtk::WebViewExt;

    // `event` runs before the view's own handler, and returning Stop ends it there.
    webview.connect_event(|_, event| {
        let ctrl_scroll = event.event_type() == EventType::Scroll
            && event
                .state()
                .is_some_and(|s| s.contains(ModifierType::CONTROL_MASK));
        if event.event_type() == EventType::TouchpadPinch || ctrl_scroll {
            Propagation::Stop
        } else {
            Propagation::Proceed
        }
    });
    webview.connect_zoom_level_notify(|view| {
        // The only zoom allowed is the interface size chosen in Appearance.
        let chosen = commands::ui_scale();
        if (view.zoom_level() - chosen).abs() > f64::EPSILON {
            view.set_zoom_level(chosen);
        }
    });
}

fn main() {
    // reqwest 0.13 / rustls 0.23 require a process-wide crypto provider to be
    // installed before any TLS client is built. Use the same provider as every
    // NATS TLS config (ns-security owns the choice: ring). Do this first — the
    // HTTP monitor client (ns-monitor) otherwise panics on startup.
    let _ = ns_security::crypto_provider().install_default();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // A page that loads again (after a crash, say) starts from nothing:
        // no one is listening to the old subscriptions any more.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                if let Some(state) = webview.try_state::<state::AppState>() {
                    state.subscriptions.cancel_all();
                }
            }
        })
        .setup(|app| {
            // Layered tracing + in-app log ring (installs the global subscriber).
            let log_store = ns_telemetry::init_telemetry(10_000).map_err(|e| e.to_string())?;
            tracing::info!("starting NATS Studio");

            // Linux: drop the native (GTK) title bar, which duplicates our own
            // TopBar and costs ~40px of height. The TopBar becomes the drag region
            // and draws minimize / maximize / close (it shows them whenever the
            // window reports it is undecorated). tao keeps undecorated windows
            // resizable from their edges on Linux. Config windows already exist
            // here but nothing has been painted yet, so the bar never flashes.
            // macOS and Windows keep their native decorations.
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                window.set_decorations(false)?;
                window.with_webview(|webview| {
                    no_page_zoom(&webview.inner());
                    recovery::watch(&webview);
                })?;
            }
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                window.with_webview(move |webview| {
                    if let Err(error) = recovery::watch(&webview, handle) {
                        tracing::warn!(%error, "can't recover the web view if it fails");
                    }
                })?;
            }

            // Composition root: build the service registry (opens the DB, etc.).
            let handle = app.handle().clone();
            let app_state = tauri::async_runtime::block_on(state::build_state(&handle, log_store))
                .map_err(|e| e.to_string())?;

            // Start the only bus->Tauri translator, then hand state to Tauri.
            let bus = app_state.events.clone();
            app.manage(app_state);
            ns_ipc::start_event_bridge(handle, &bus);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::app_health,
            commands::settings_get,
            commands::settings_update,
            commands::ui_set_scale,
            commands::log_query,
            commands::connection_list_profiles,
            commands::connection_create_profile,
            commands::connection_update_profile,
            commands::connection_delete_profile,
            commands::connection_connect,
            commands::connection_disconnect,
            commands::connection_list,
            commands::connection_get_status,
            commands::pubsub_publish,
            commands::pubsub_request,
            commands::pubsub_subscribe,
            commands::pubsub_unsubscribe,
            commands::pubsub_ack,
            commands::js_list_streams,
            commands::js_get_stream,
            commands::js_create_stream,
            commands::js_update_stream,
            commands::js_stream_subjects,
            commands::js_delete_stream,
            commands::js_purge_stream,
            commands::js_list_consumers,
            commands::js_create_consumer,
            commands::js_update_consumer,
            commands::js_delete_consumer,
            commands::js_pause_consumer,
            commands::js_resume_consumer,
            commands::js_fetch_messages,
            commands::js_list_buckets,
            commands::js_kv_keys,
            commands::js_kv_get,
            commands::js_kv_put,
            commands::js_kv_delete,
            commands::js_kv_create_bucket,
            commands::js_kv_history,
            commands::js_kv_watch,
            commands::js_kv_delete_bucket,
            commands::monitor_varz,
            commands::monitor_connz,
            commands::connection_ping,
            commands::connection_identity,
            commands::js_get_messages,
            commands::js_account_info,
            commands::js_delete_message,
            commands::js_list_object_buckets,
            commands::js_list_objects,
            commands::js_get_object,
            commands::js_delete_object,
            commands::js_object_create_bucket,
            commands::js_object_delete_bucket,
            commands::js_object_put,
            commands::js_object_put_file,
            commands::js_object_get_file,
            commands::saved_requests_list,
            commands::saved_requests_create,
            commands::saved_requests_update,
            commands::saved_requests_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the NATS Studio application");
}
