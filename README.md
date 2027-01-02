<div align="center">

<img src="website/assets/brand/logo.svg" width="128" alt="NATS Studio logo" />

# NATS Studio

**The desktop GUI for [NATS](https://nats.io). Connect, publish, subscribe, and manage JetStream in one native app.**

[![CI](https://github.com/himanshu-systems/nats-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/himanshu-systems/nats-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Platforms](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-informational)
![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%20v2%20%2B%20Rust%20%2B%20React-24C8A0)

### [🌐 Website](https://nats.studio) · [⬇️ Download](https://github.com/himanshu-systems/nats-studio/releases/latest) · [🎬 Watch the video](https://nats.studio/assets/media/demo.mp4)

<img src="docs/media/demo.webp" width="900" alt="Tour of NATS Studio: live server metrics, permissions, streams, tailing subjects, publishing, consumers, key-value, a read-only connection and the light theme" />

</div>

---

## What is it?

NATS Studio is a fast, native desktop app for working with [NATS](https://nats.io) and JetStream. It's similar to what RedisInsight is for Redis or pgAdmin is for Postgres. Instead of connecting a series of `nats` CLI commands, you get a live, clickable interface to check messages, browse streams, debug consumers, and monitor your server in real time.

It’s built with **Rust + Tauri v2** (small, secure, no Electron) and **React + TypeScript**. It comes as a single native binary for Windows, macOS, and Linux.

## Features

**Connections and overview**
- Saved connection profiles with user/password, token, NKey or a `.creds` file, with TLS and mTLS. Secrets stay in the OS keychain.
- Label a connection **Production**: it is marked on every page, and deleting or purging there needs the name typed.
- Set a connection to **read-only** or **write-only** to guard against mistakes. Your server's permissions remain the real limit.
- The overview shows who you are logged in as and what you may publish and subscribe to, with a live test against the server, plus server health and JetStream usage.

**Appearance**
- Eight colour themes in light and dark, your own accent colour and reduced motion.
- Choose the interface font and the code font (shipped with the app, so it looks the same on every machine), one text size for the whole app, ligatures and line wrapping.
- Zoom the whole window (Ctrl or ⌘ with + − 0) and shrink the sidebar to icons (Ctrl or ⌘ B).
- Times as local, with milliseconds, or ISO 8601 (UTC). It can reopen the last page you were on.

**Messages**
- **Live Tail** subscribes with wildcards and queue groups, with filtering, pause, export and manual replies to requests.
- **Subject Checker** shows who would receive a subject: connected subscribers, the streams that store it and their consumers.
- **Publisher** offers templates with `{{uuid}}`, `{{seq}}` and `{{timestamp}}` variables, JSON validation, headers and burst mode.
- **Request-Reply** console and **Saved Requests** you can fire again.
- **Message Browser** pages through stored JetStream messages.
- **Consumer Lab** fetches a batch so you can ack, nak or term each message.
- **Dead Letters** lists messages that consumers gave up on.
- **Sessions** records live traffic to a file and replays it at up to 5× speed.
- **Payload viewer** reads JSON, text, hex, Base64, MessagePack and Protobuf without a schema.

**JetStream**
- **Streams**: create, edit, delete and purge (all, by subject, keep-N, up to a sequence).
- **Consumers**: durable pull and push consumers, replay from a sequence or time, pending and ack state, pause and resume.
- **Key-Value**: create and delete buckets; get, put or delete keys, see their history, restore a value and watch changes live.
- **Object Store**: create and delete buckets; upload, download or delete objects.

**Monitoring**
- **Metrics**: live message and byte rates, clients and server health from the monitoring endpoint.
- **Services**: NATS micro-service discovery via `$SRV.PING`.

## Screenshots

| Overview | Live Tail |
| --- | --- |
| <a href="website/assets/shots/overview-dark-2720.webp"><img src="website/assets/shots/overview-dark-1360.webp" alt="Overview" /></a> | <a href="website/assets/shots/livetail-dark-2720.webp"><img src="website/assets/shots/livetail-dark-1360.webp" alt="Live Tail" /></a> |

| Streams | Metrics |
| --- | --- |
| <a href="website/assets/shots/streams-dark-2720.webp"><img src="website/assets/shots/streams-dark-1360.webp" alt="Streams" /></a> | <a href="website/assets/shots/metrics-dark-2720.webp"><img src="website/assets/shots/metrics-dark-1360.webp" alt="Metrics" /></a> |

| Publisher | Read-only connection |
| --- | --- |
| <a href="website/assets/shots/publisher-dark-2720.webp"><img src="website/assets/shots/publisher-dark-1360.webp" alt="Publisher" /></a> | <a href="website/assets/shots/readonly-publisher-dark-2720.webp"><img src="website/assets/shots/readonly-publisher-dark-1360.webp" alt="Read-only connection" /></a> |

## Install

### Download (recommended)
Get the latest installer from the [**Releases**](https://github.com/himanshu-systems/nats-studio/releases/latest) page, or let [nats.studio](https://nats.studio) suggest the right one for your computer.

| System | Processor | File |
| --- | --- | --- |
| Windows | x64 | `x64-setup.exe` or `.msi` |
| macOS | Apple Silicon | `aarch64.dmg` |
| macOS | Intel | `x64.dmg` |
| Linux | x64 | `.AppImage`, `.deb` or `.rpm` |

There is no ARM build for Windows or Linux yet.

### Homebrew (macOS)

```bash
brew tap himanshu-systems/nats-studio https://github.com/himanshu-systems/nats-studio
brew trust --cask himanshu-systems/nats-studio/nats-studio
brew install --cask himanshu-systems/nats-studio/nats-studio
```

The builds are not code-signed yet, so your computer may warn you on first launch:
- **Windows:** choose **More info**, then **Run anyway**.
- **macOS:** open the app once, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. If macOS says the app is damaged, run `xattr -cr "/Applications/NATS Studio.app"`.

### Build from source
Prerequisites: [Rust](https://rustup.rs), [Node 22.12+](https://nodejs.org), [pnpm](https://pnpm.io), and the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS (WebView2 for Windows, `webkit2gtk` for Linux).

```bash
git clone https://github.com/himanshu-systems/nats-studio.git nats-studio
cd nats-studio
pnpm install
cd apps/desktop && pnpm tauri build   # or `pnpm tauri dev` to run locally
```

### Need a NATS server to try it?
A ready-to-use broker with JetStream and monitoring is included:

```bash
docker compose -f deploy/nats/docker-compose.yml up -d   # nats://127.0.0.1:4222
```

## Architecture

This is a layered Rust workspace that inverts dependencies (18 crates): typed wire contract (`ns-types`), domain ports (`ns-core`), adapters (`ns-nats`, `ns-storage`, `ns-security`, `ns-monitor`, …), services (`ns-pubsub`, `ns-jetstream`, `ns-connection`), and the Tauri binary as the sole composition root. Each major dependency is limited to one crate, and the front end communicates with the back end over a typed IPC surface generated from Rust via [typeshare](https://github.com/1Password/typeshare).

## Roadmap

Recently shipped:

- Read-only and write-only access per connection
- Push & pull JetStream consumers, with replay from a specific sequence or timestamp
- Manual reply panel in Live Tail: respond to requests by hand, including service-style error replies
- Saved Requests: reusable Publish / Request-Reply templates with variables
- Save & Replay message sessions: record live traffic, replay it back at 1×–5× speed
- Export message history to JSON/CSV from Live Tail and Message Browser

Planned:

- Code-signed installers (Apple Developer ID + Windows Authenticode)

Have an idea? Open an issue with what you'd like to see next.

## Contributing

Issues and pull requests are welcome. If you use NATS and discover something that's missing or doesn't work well, let me know. Your feedback will help shape future developments.

## Connect

- LinkedIn: [himanshuchavda](https://www.linkedin.com/in/himanshuchavda/)
- Email: himanshu.tech.profile@gmail.com

## License

[MIT](LICENSE) © Himanshu Chavda

<div align="center">
Not affiliated with Synadia or the NATS project. NATS is a trademark of its respective owner.
</div>
