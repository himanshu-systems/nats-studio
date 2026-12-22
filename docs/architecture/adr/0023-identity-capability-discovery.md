# ADR-0023 — Identity and capability discovery

- **Status:** PROPOSED
- **Date:** 2026-12-09
- **Issue:** [#40](https://github.com/himanshu-systems/nats-studio/issues/40) (narrows [ADR-0020](./0020-session-authority.md))
- **Touches frozen crates:** `ns-types` (additive: one `ConnectionOptions` field, one `EventPayload` variant), `ns-core` (one `NatsClient` method with a default body, one `ConnectSpec` field). Nothing existing changes shape, so no `APP_SCHEMA_VERSION` bump (ADR-0006).
- **Numbering:** 0021 and 0022 are reserved by the architecture README (client ports, persistence), so this record takes 0023.

## 1. Context

NATS enforces permissions on the server, per user and per subject. Today the
app learns nothing from that enforcement:

| What the user sees | Why (code as of `718b3df`) |
|---|---|
| A wrong password, a TLS failure and an unreachable host all read "Connection timed out" (`CONNECTION_TIMEOUT`, retriable). | `ns-nats/src/client.rs` maps every `ConnectError` to `NatsError::Connect`. |
| A request the user may not publish waits for its whole timeout, then fails with a generic error, although the server refused it at once. | No `event_callback` is registered, so the server's `-ERR 'Permissions Violation …'` never leaves async-nats. |
| When the broker restarts, the status stays "Connected"; `Reconnecting` is never shown. | async-nats reconnects by itself (`max_reconnects(0)` means *unlimited* in 0.53, `options.rs:1052`) and nothing mirrors its events. The comment in `client.rs` saying a supervisor owns reconnection is wrong: there is none. |
| The app cannot say who you are or what you may do. | ADR-0020 §3.2 derives permissions from the user JWT only, which leaves password, token and NKey users with nothing. |

### 1.1 Verified facts

Checked against NATS 2.15.3 (the dev broker) with raw-protocol probes, and in the async-nats 0.53.0 source.

- **`$SYS.REQ.USER.INFO` answers for every auth method,** not only JWT: any user whose publish permissions allow that subject gets `{"data":{"user","account","account_name","permissions"?}}`. `permissions` is absent when the user is unrestricted.
- **Violation texts:** `Permissions Violation for Publish to "<subject>"`, `Permissions Violation for Subscription to "<subject>"`, the same with ` using queue "<q>"` for a queue subscription, and `Permissions Violation for Publish with Reply of "<subject>"` when a publish carries a reserved reply subject such as `_R_.…`.
- **`allow_responses` is enforced per request:** a responder may send one reply to a reply subject it received; a second reply is refused as `Publish to "<reply>"`.
- **Requests through a service import arrive with headers** (`HMSG`, carrying `Nats-Request-Info`) and a rewritten `_R_.…` reply subject.
- **The connection stays open** after a violation; only that one operation is refused.
- **The text reaches the client's event stream.** async-nats trims the quotes around the `-ERR` text (`connection.rs:159`) and emits `Event::ServerError(ServerError::Other(text))`. Authorization failures arrive as `ServerError::AuthorizationViolation`.
- **Events can be dropped.** They are sent with `try_send` on a 128-slot channel (`lib.rs:1048`): the stream is a hint, not a ledger.
- **`flush()` is not a server round trip.** It completes when the write buffer reaches the socket (`lib.rs:654-663`), not on the server's PONG, so "flush, then look for an error" proves nothing by itself.
- **Reconnect timing:** the first retry is immediate, then 2^(n-1) ms capped at 4 s (`connector.rs:234`). *Corrected 2026-12-10:* retrying does **not** stop when the server rejects the credentials. A rejected attempt ends that round (`connector.rs:953`), is reported as `ClientError::Other("authorization violation")` (or `"failed signing nonce"`), and the loop starts the next round (`connector.rs:804-832`). Measured: 10 attempts in the first second, then one every 4 s, for as long as the process runs. It can also land on any server the cluster advertised (`connect_urls`).
- **The reconnect loop outlives the client.** While it runs, the connection handler does not read commands, so dropping every `Client` does not end it, and `flush()` waits until a reconnect succeeds (`lib.rs:985-994`, `client.rs:875`). No public API stops it.
- **`ServerInfo` has no `remote_account`,** although the server sends it after CONNECT. The account name has to come from `USER.INFO`.
- **Requests need an inbox subscription.** async-nats subscribes `<inbox_prefix>.<nuid>.*` at the first request (`custom_inbox_prefix`, default `_INBOX`). A user who may not subscribe there can publish but never receives a reply.
- **System subjects:** ordinary users may request `$SYS.REQ.ACCOUNT.PING.CONNZ` and `.STATZ` for their own account; `$SYS.REQ.SERVER.PING.*` needs the system account.

## 2. Decision

### 2.1 Where permissions come from

On every connect *and every reconnect* (a config reload or a JWT update can change permissions), resolve the session identity from the first source that answers:

1. **Server-reported:** request `$SYS.REQ.USER.INFO` (1 s timeout). It gives the user, the account and the effective allow/deny lists.
2. **Claimed:** for `Creds` and `Jwt` auth, decode the user JWT's claims locally (base64url + JSON, no signature check; the server already checked it). Used only when step 1 fails.
3. **Unknown:** neither answered. The UI says "permissions unknown", disables nothing up front, and learns from denials as they happen (§2.3).

The source travels with the result and is shown, so a claim is never presented as fact.

**Implemented so far (2026-12-10):** step 1 and step 3. `connection_identity` returns a `SessionIdentityDto` (`source`, user, account, server, cluster, allow/deny lists, `allow_responses`, seconds to expiry, `reason` when unknown) and a few capability checks the app needs: listing streams, reading stored messages, creating and deleting streams, creating consumers (`publish` on the `$JS.API` subject), and receiving replies (`subscribe` under the profile's inbox prefix). Each check is matched in Rust against a concrete subject with a stand-in name (`yes`); a check whose subject is allowed only for particular names, such as `$JS.API.STREAM.CREATE.ORDERS`, is `partial`. The frontend asks once per connection and again on each `ServerInfoUpdated`, which a reconnect emits. The Overview shows it. Step 2 (JWT claims) is not built yet; checked live against the secured cluster (`alice`, `bob` with an NKey), the dev broker (`app`, no limits) and `nouserinfo` (unknown in under 1 ms, with the reason).

### 2.2 Subject matching lives in `ns-core`, in Rust only

`ns-core::subject` gets the one matcher. It cannot live in `ns-subject`, which is layer 2, because `ns-nats` (layer 1) needs it for attribution; `ns-subject` builds on it later. The matcher: `*` matches one token, `>` one or more trailing tokens, deny wins over allow, and a missing allow list means "everything". It serves violation attribution (§2.3) and the Phase 2 capability view. The frontend receives verdicts and never matches subjects itself.

### 2.3 A denied operation fails at once and names the subject

- `ns-nats` registers `ConnectOptions::event_callback`. The callback hands each event to a per-client `Guard`, which attributes violations against its registry of operations in flight and then fans the event out on a `tokio::sync::broadcast` of `ClientEvent`. Doing both in the one callback means the `attributed` flag is decided before anyone sees the event. `NatsClient` gains `events()`, whose default body returns `None`, so test doubles still compile.
- `parse_violation(text) -> Option<Violation { op, subject, queue }>` is a pure function, unit-tested for every text form in §1.1.
- **Attribution is by exact subject, never by timing.** Each JetStream adapter method declares the API subjects it may publish to (table below). The call is raced (`tokio::select!`) against the violation stream. A `Publish to` violation whose subject matches one the call declared ends that call with `PERMISSION_DENIED` and a message naming the subject. Two concurrent calls on the same denied subject both fail, which is right: the server denies both.
- **A violation that matches nothing in flight fails nothing.** It becomes a `PermissionViolation` event (§2.6) and a log line. A denied create therefore never fails an allowed list running beside it.
- **Blocked inbox:** a `Subscription to "<inbox_prefix>.…"` violation sets `inbox_blocked` on the client (cleared on reconnect). While it is set, `request` and every JetStream call fail at once with `PERMISSION_DENIED`, explaining that replies cannot reach this user and pointing to the profile's inbox-prefix option (§2.6).
- **Core publish and subscribe** have no acknowledgement in the protocol, and `flush()` is no barrier (§1.1). A publish request may carry `confirmMs`: the adapter registers the subject, publishes, flushes, and waits that long (capped at 2 s) for a matching `Publish to` violation, which turns the result into a denial. Interactive single sends (reply sender, Consumer Lab ack/nak, saved requests, dead-letter redelivery) use 300 ms. Loops such as "Ack all" pass nothing and do not wait; their refusals arrive as unattributed events and the UI shows them as notices. The window is fixed rather than derived from the RTT because the adapter's `rtt()` times `flush()`, which is not a round trip either.
- **Subscriptions** need no window: a matching `Subscription to` violation (subject and queue) ends that subscription whenever it arrives, and `Subscription::take_error()` gives the reason, which Live Tail shows.
- Requests and JetStream calls keep their timeouts; attribution only cuts them short.

JetStream API subjects. `P` is the API prefix, `$JS.API` (or `$JS.<domain>.API` with a domain); `[.…]` means the bare subject or any longer one.

| Adapter method | May publish to |
|---|---|
| `account_info` | `P.INFO` |
| `list_streams`, `list_buckets`, `list_object_buckets` | `P.STREAM.LIST` |
| `get_stream`, `stream_subjects` | `P.STREAM.INFO.{s}` |
| `create_stream` | `P.STREAM.CREATE.{s}` |
| `update_stream` | `P.STREAM.INFO.{s}`, `P.STREAM.UPDATE.{s}` |
| `delete_stream` | `P.STREAM.DELETE.{s}` |
| `purge_stream` | `P.STREAM.INFO.{s}`, `P.STREAM.PURGE.{s}` |
| `list_consumers` | `P.STREAM.INFO.{s}`, `P.CONSUMER.LIST.{s}` |
| `create_consumer` | `P.STREAM.INFO.{s}`, `P.CONSUMER.CREATE.{s}[.…]` |
| `update_consumer` | `P.STREAM.INFO.{s}`, `P.CONSUMER.INFO.{s}.{c}`, `P.CONSUMER.CREATE.{s}.{c}[.…]` |
| `delete_consumer` | `P.STREAM.INFO.{s}`, `P.CONSUMER.DELETE.{s}.{c}` |
| `fetch_messages` | `P.STREAM.INFO.{s}`, `P.CONSUMER.INFO.{s}.{c}`, `P.CONSUMER.MSG.NEXT.{s}.{c}` |
| `get_messages` | `P.STREAM.INFO.{s}`, `P.STREAM.MSG.GET.{s}`, `P.DIRECT.GET.{s}[.…]` |
| `delete_message` | `P.STREAM.INFO.{s}`, `P.STREAM.MSG.DELETE.{s}` |
| KV and Object methods | the same subjects on the backing stream (`KV_{b}`, `OBJ_{b}`), plus their data subjects `$KV.{b}.>` and `$O.{b}.>` |

The table is code, beside the adapter in `ns-nats`, so a method and its subjects change in one diff. If async-nats changes a subject, attribution misses and the call falls back to its timeout: slower, never wrong. The live tests in §4 catch that drift.

### 2.4 Connect errors say what failed

| `ConnectErrorKind` | Becomes | Retriable |
|---|---|---|
| `Authentication`, `AuthorizationViolation` | `NatsError::Auth` → `AUTH_FAILED` | no |
| `Tls` | `NatsError::Tls` → `TLS_ERROR` | no |
| `TimedOut` | `NatsError::Connect` → `CONNECTION_TIMEOUT` | yes |
| `Dns`, `Io`, `MaxReconnects` | `NatsError::Io` → `IO`, message names the server | yes |
| `ServerParse`, `Configuration` | `NatsError::InvalidAddress` | no |

### 2.5 Reconnects: async-nats keeps reconnecting, the app reports it

We keep the library's reconnect loop (replacing it would also mean re-creating every subscription) and mirror its events into `ConnectionStatus`:

| Client event | Status / action |
|---|---|
| `Disconnected` | `Reconnecting` |
| `Connected` | `Connected`; refresh server info and identity (§2.1); clear `inbox_blocked` |
| `ServerError(AuthorizationViolation)` (access revoked while connected) or `ClientError::Other("authorization violation" / "failed signing nonce")` (a reconnect refused) | `Failed`, reason "the server rejected the credentials"; the reconnect loop is parked (below) |
| `Closed` | `Failed`, unless the user disconnected |
| `LameDuckMode` | stays `Connected`; notification "server is shutting down" |
| `SlowConsumer(sid)` | notification, at most one per subscription per minute |

Since the loop can't be stopped (§1.1), the client parks it. The guard holds a `stopped` flag, set on a rejection and on `drain()` (the user disconnected). A `reconnect_delay_callback` reproduces async-nats' own backoff and returns 24 hours while the flag is set. A successful connect clears it. `drain()` waits at most 2 s for its flush, so disconnecting from an unreachable server returns. Tests: a fake server that accepts one login, drops it, then refuses every later login sees at most 4 logins (10 or more without the parking), and `drain()` returns while the server is gone.

Trade-off: a `.creds` file is re-read on every connect, so the retry loop used to pick up a file rotated *after* a rejection (an expired JWT, say). Now the user reconnects to use it. A file rotated before the old JWT expires is picked up on the next reconnect as before.

Because events can be dropped (§1.1), a later check of `Client::connection_state()` should correct the status when the two disagree; this is not implemented yet, since connection events are rare enough not to overflow the 128-slot channel in practice. The misleading comment on `max_reconnects(0)` is fixed.

### 2.6 Contract additions (all additive)

- `ConnectionOptions.inbox_prefix: Option<String>` with `#[serde(default)]`, passed to `custom_inbox_prefix` through a new `ConnectSpec.inbox_prefix`. Validation: a subject without wildcards that does not start with `$`.
- `EventPayload::PermissionViolation(PermissionViolationDto { connection_id, operation, subject, queue, attributed })` on a new topic `ns://connection/permission`; `attributed` says whether a call was failed by it.
- `NatsClient::events()`, `NatsClient::publish_confirmed()` and `Subscription::take_error()`, each with a default body.
- `PublishRequest.confirm_ms: Option<u64>` with `#[serde(default)]`.
- Error-explainer entries (`KNOWN_ERROR_HINTS` in `features/messaging/message.tsx`) for a denied JetStream API subject, the blocked inbox, and `AUTH_FAILED`.

## 3. Consequences

- A denied JetStream call or request fails within about one round trip, naming the subject, instead of after its timeout.
- A wrong password fails at once, says so, and is not retried.
- The status shows reconnects as they happen, and identity is refreshed after each.
- Every JetStream adapter method carries a subject list to maintain. Drift degrades to the old timeout, never to a wrong error.
- A core publish denial is caught within a bounded window, not proven; the Publisher says which window it waited.
- ADR-0020 keeps only the session guardrail (a per-profile override narrows what the server allows, never widens it) and builds on §2.1 instead of its JWT-only derivation.

## 4. Verification

Live tests (`#[ignore]`, against `deploy/nats`) use fixture users in `deploy/nats/accounts.conf`:

| User | Expectation |
|---|---|
| `app` with a wrong password | `AUTH_FAILED` in under 1 s, no reconnect attempts |
| `limited` | every JetStream call `PERMISSION_DENIED` in under 1 s, naming `$JS.API.…`; `USER.INFO` returns its lists |
| `readonly` | lists and infos work; create, update, delete and purge are denied; a denied create beside a running list does not fail the list |
| `denylist` | subscribing to `secret.>` and publishing to `secret.x` are denied; everything else works |
| `teaminbox` | requests fail as "inbox blocked" with the default prefix and work with `_INBOX_team` |
| `nouserinfo` | permissions "unknown", with the reason; nothing disabled up front |
| `alice` / `bob` on the secured cluster | `USER.INFO` gives the user (`bob` as his NKey public key), account `APP` and the role's lists; `alice` may not create or delete streams, `bob` also may not create consumers |
| `responder` | answers requests on `svc.>`; any other publish is denied |
| `app` across a broker restart | `Connected → Reconnecting → Connected`, identity refreshed |
| a user removed from the secured cluster (`deploy/nats/access`) while connected | `Disconnected`, then `Failed` ("the server rejected the credentials"), then no further attempts (checked over 8 s) |

The `PARTNER` account (service export `partner.api.>`, stream export `partner.events.>`, both imported by `APP`) is the fixture for the Phase 2 imports/exports view.

## 5. Alternatives considered

- **Permissions from the JWT only** (ADR-0020 §3.2): leaves every non-JWT user with nothing, while `USER.INFO` answers for all of them.
- **Fail every in-flight call on any violation:** one denied call would fail unrelated allowed calls beside it.
- **Attribute by timing** ("a violation arrived while this call ran"): wrong as soon as two calls overlap.
- **Our own reconnect supervisor** (`max_reconnects(1)` and a retry loop): duplicates async-nats and loses its subscription replay.
- **Matching in TypeScript as well:** two implementations of the same rules drift apart.

## 6. Open questions

1. A true barrier for core publish (a server PING/PONG after the PUB) would replace the window in §2.3, but async-nats 0.53 has no public ping. The same gap makes the displayed RTT a local write latency. Ask upstream for a ping, or measure whether the window is good enough.
2. An operator-mode (JWT) broker fixture built with `nsc` is left to Phase 2, where the JWT claim path (§2.1 step 2) is exercised.
