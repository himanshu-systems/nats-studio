# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- **Message and byte rates on Metrics and Overview were too low when clients
  connect and disconnect.** They were summed over the connections open at
  each poll, so traffic from short-lived connections was lost: with 1,000
  msg/s from one long-lived client plus 2,000 msg/s from short-lived ones,
  Metrics showed about 1,000 msg/s. Rates now come from the server's own
  client-only counters (`/varz` `in_client_*` / `out_client_*`) and are
  timed by the server clock (`now`), so the same load shows 2,990 to 3,000 msg/s.
  The "Msgs in/out" and "Bytes in/out" totals had the same problem (8,271
  shown when the server had received 129,925) and now show the server totals
  since start.
- A server restart, or returning to the view after a pause, now starts the
  chart over. Before, it showed a rate of 0 or a long-window average as if
  it were current.
- Rates below 1 msg/s are shown with a decimal (`0.3 msg/s`) instead of
  being rounded to `0`.
- Chart axes now have round-number gridlines (KiB/MiB steps for byte
  charts). An idle chart no longer shows labels like `2, 1, 1, 0`.
- Overview's client count uses the server's total, not just the first
  page of `/connz` (1,024 connections).

### Changed
- **Metrics page redesigned.** Rates are the main numbers and each tile
  shows its unit. Totals since server start appear below each rate. New
  server tiles: CPU (as % of one core and as a share of all cores), memory
  (RSS, MiB), connections against `max_connections`, and slow-consumer
  events (marked as cumulative). JetStream file and memory usage is shown
  against the server limits, with API request and error counts. Every
  metric has an (i) tooltip that says what it measures and which endpoint
  field it comes from.
- Overview's "Data processed / sec" (in+out added together) is now "Client
  traffic" with separate in and out lines. Adding them double-counted
  fan-out. "Subscriptions" now says how many the clients hold and how many
  are the server's own: an idle server reports about 100 subscriptions and
  all of them are internal.

## [0.4.0] - 2026-12-08

### Added
- **Linux: the app now uses the full window height.** The gray native (GTK)
  title bar is gone; NATS Studio's own top bar takes its place. Drag it to
  move the window, double-click it to maximize, and use the minimize /
  maximize / close buttons at its right. Edges still resize the window.
  macOS and Windows keep their native title bars.
- **Services shows where every instance runs.** Each micro-service instance
  is matched to the client connection hosting it, with its client name, IP
  and port, account and user, client library, RTT, connected time, idle time
  and message counts. Each endpoint also lists every connection subscribed
  to its subject, including plain or wildcard listeners. The details come
  from the server's monitoring port (`/connz?subs=1&auth=1`); if that can't
  be reached, the page says so and points to the Monitoring URL setting.
- Connection profiles can authenticate with a **`.creds` file**, a pasted
  **user JWT + NKey seed**, or an **NKey seed** alone, so NATS Studio can
  connect to servers running in operator (decentralized JWT) mode. Seeds go
  to the OS keychain like other secrets; the `.creds` file is read on every
  connect, so a rotated file is picked up. (#38)
- Streams and Consumers redesigned for day-to-day developer use: a sortable,
  filterable table (arrow keys move the selection) with a detail pane that
  has Overview, Config, JSON and CLI tabs. The JSON tab is in JetStream API
  format, and the CLI tab is a paste-ready `nats … add --config` recipe.
  Consumers show a plain-language health verdict (no puller, redelivering,
  backlog, …), a "Needs attention" filter, and a position-in-stream bar.
  Cross-links: stream → Message Browser / its consumers; consumer → Consumer
  Lab / Live Tail / its stream. Create forms open in a drawer, accept human
  units (`7d`, `1h30m`, `512MiB`, `1_000_000`), expose discard, replicas,
  max message size, duplicate window and description, and preview the
  result as JSON/CLI.
- Every split view is resizable: drag the divider between the panes in Live
  Tail, Sessions, Message Browser, Publisher, Request/Reply, Streams,
  Consumers, Key-Value, Object Store, and Connections. The nav sidebar
  resizes from its right edge. Dividers are keyboard-operable
  (`role="separator"`, arrow keys, Shift for a larger step, Home/End for the
  bounds, Enter or double-click to reset) and each position is remembered per
  view.
- Consumer Lab and the consumer list link straight to Live Tail with a push
  consumer's deliver subject pre-filled.
- Services scans on open instead of waiting for a Discover click, and its
  empty state explains that only micro-framework services register on `$SRV`.

### Fixed
- **Editing a profile that used `.creds`, JWT or NKey auth reset it to "No
  auth" on save.** The edit form only recognised username/password and token,
  so any other auth kind silently fell back to none.
- **Streams, Consumers, Consumer Lab, Message Browser, Key-Value and Object
  Store showed data only intermittently.** Visited views stay mounted, so
  these lists fetched once and never refreshed: a list loaded before
  JetStream was ready, during a reconnect, or after a single transient IPC
  error stayed empty or errored for the rest of the session, and resources
  created elsewhere never appeared. They now poll, which also lets a one-off
  failure recover on its own.
- **The Services page reported "no services responded" while services were
  running.** Opening a subscription returned before the SUB reached the
  server, so the `$SRV.PING` published immediately afterwards could overtake
  it and the replies went nowhere. Subscriptions are now flushed before the
  caller gets a handle, which fixes the race for every subscriber.
- Consumer Lab explains that push consumers deliver to a subject rather than
  being fetched, instead of reading as a broken page.

### Changed
- Rust dependencies updated, including fixes for the security advisories
  flagged by `cargo-deny`.
- Release notes on GitHub are now taken from this changelog.
- Website: published `llms.txt` (including when NATS Studio is and isn't the
  right recommendation), JSON-LD identity, `sitemap.xml`, `robots.txt`, a
  markdown twin of every page, plus real `/about`, `/contact`, `/privacy`,
  and `/docs` pages and an agent-friendly 404.

## [0.3.0] - 2026-07-26

### Added
- Push consumers as well as pull, and a deliver policy that can replay from a
  specific stream sequence or timestamp.
- Manual reply panel in Live Tail — answer a request by hand, including
  service-style error replies (`Nats-Service-Error`).
- Saved Requests: reusable publish and request templates with variables,
  usable from the Publisher and Request/Reply forms.
- Save & Replay message sessions — record live traffic to JSON and replay it
  at 1×–5× speed.
- Export message history as JSON or CSV from Live Tail and Message Browser.
- Jump straight to a sequence number in Message Browser.
- Warning when a consumer's filter subject doesn't overlap its stream's
  subjects (it would create fine but never receive anything), and a hard
  block when a push consumer's deliver subject would form a delivery cycle.
- Heads-up when a new connection profile points at a server an existing
  profile already uses.
- First frontend test suite (vitest + Testing Library).

### Fixed
- Session Recorder: captured messages appear while recording rather than only
  after Stop; Save/Load no longer restart the recording (both buttons
  submitted the surrounding form); guards against a double-click on Start.
- Export and Save now confirm what they wrote — a Tauri window has no
  download bar, so a successful save previously gave no feedback at all.
- Consumer Lab messages start collapsed with a preview and expand on click.

## [0.2.1] - 2026-07-25

### Fixed
- App and website icons rendered with transparent backgrounds, and the
  Windows installer shipped without an icon.
- `xtask` parsed TOML manifests through `FromStr`, which broke against
  toml 1.1.
- Release workflow pinned to a Rust toolchain version that does not exist.
- Reverted a frontend dependency bump that broke the build.

## [0.2.0] - 2026-07-25

### Added
- Object Store streaming upload and download with live progress.
- Dead Letter redeliver and purge actions.
- Services page: per-endpoint stats and schema.
- TLS and mTLS configuration in the connection UI, and auto-update.
- Consumers list spanning every stream, optionally grouped by filter subject.
- Monitoring URL moved into the connection profile, so it is set once.
- MessagePack and Protobuf publish formats; published messages carry a
  `Content-Type` header.
- Landing page on GitHub Pages.

### Fixed
- `window.confirm` does not reliably block in a Tauri webview, so every
  destructive action now uses a real modal that names its consequences.
- The app's own polling inflated the Overview throughput charts.
- Feature views did not fill the window width.
- Work Queue stream rejections are explained and prevented up front.
- rustls ring crypto provider is installed at startup.

## [0.1.0] - 2026-07-19

First public release.

### Added
- Connection manager with credentials stored in the OS keychain.
- Live Tail with per-subscription filtering and a multi-format payload viewer
  (JSON, Text, Hex, Protobuf, MessagePack, Base64).
- Publisher with body-format conversion and burst publishing.
- Request/Reply, Subject Browser, and Consumer Lab.
- JetStream: streams, consumers, Key-Value, and Object Store — including
  create/upload from the UI.
- Dead Letter monitor via JetStream advisory subscriptions.
- Monitoring dashboard: server info, health, RTT, and throughput charts.
- State persistence across tabs (visited views stay live).
- Cross-platform installers (Windows `.msi`/`.exe`, macOS `.dmg`, Linux
  `.AppImage`/`.deb`) built per-OS in CI.

[Unreleased]: https://github.com/himanshu-systems/nats-studio/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/himanshu-systems/nats-studio/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/himanshu-systems/nats-studio/releases/tag/v0.1.0
