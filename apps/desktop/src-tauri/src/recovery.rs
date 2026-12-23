//! Bringing the window back when the web view's process ends. Without this the
//! window stays frozen or blank until the app is closed. On macOS Tauri already
//! reloads the page itself.

#![cfg_attr(target_os = "macos", allow(dead_code))]

use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(60);
const MAX_RELOADS: usize = 3;

/// Stops a page that crashes as it loads from being reloaded forever.
#[derive(Debug, Default)]
pub struct ReloadLimit(Vec<Instant>);

impl ReloadLimit {
    /// Whether to reload now; counts it if so.
    pub fn allow(&mut self, now: Instant) -> bool {
        self.0
            .retain(|then| now.saturating_duration_since(*then) < WINDOW);
        let allowed = self.0.len() < MAX_RELOADS;
        if allowed {
            self.0.push(now);
        }
        allowed
    }
}

/// Reload the page when WebKit's web process ends (a crash, or too much memory).
#[cfg(target_os = "linux")]
pub fn watch(webview: &tauri::webview::PlatformWebview) {
    use webkit2gtk::WebViewExt as _;

    let limit = std::cell::RefCell::new(ReloadLimit::default());
    webview
        .inner()
        .connect_web_process_terminated(move |view, reason| {
            tracing::error!(?reason, "the web view process ended");
            if limit.borrow_mut().allow(Instant::now()) {
                view.reload();
            }
        });
}

/// Reload the page when WebView2's renderer ends. If its browser process ends
/// the web view can't be used again, so the app restarts, unless it has only
/// just started: restarting that could go on forever.
#[cfg(windows)]
pub fn watch(
    webview: &tauri::webview::PlatformWebview,
    app: tauri::AppHandle,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    };
    use webview2_com::ProcessFailedEventHandler;

    let started = Instant::now();
    let mut limit = ReloadLimit::default();
    let handler = ProcessFailedEventHandler::create(Box::new(move |view, args| {
        let (Some(view), Some(args)) = (view, args) else {
            return Ok(());
        };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        // SAFETY: `args` is the live event argument WebView2 passed in.
        unsafe { args.ProcessFailedKind(&mut kind)? };
        tracing::error!(kind = kind.0, "a web view process failed");
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            && limit.allow(Instant::now())
        {
            // SAFETY: `view` is the web view that raised the event.
            unsafe { view.Reload()? };
        } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
            && started.elapsed() > WINDOW
        {
            app.request_restart();
        }
        Ok(())
    }));
    let mut token = 0_i64;
    // SAFETY: called on the UI thread with the window's own controller.
    unsafe {
        webview
            .controller()
            .CoreWebView2()?
            .add_ProcessFailed(&handler, &mut token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reloads_a_few_times_a_minute_and_no_more() {
        let start = Instant::now();
        let mut limit = ReloadLimit::default();
        for second in 0..3 {
            assert!(limit.allow(start + Duration::from_secs(second)));
        }
        assert!(
            !limit.allow(start + Duration::from_secs(10)),
            "a crash loop"
        );
        assert!(limit.allow(start + Duration::from_secs(120)), "much later");
    }
}
