# ADR-0020 — Per-connection session authority (Read / Write / Read+Write)

- **Status:** PROPOSED (amended 2026-12-09: narrowed to the session guardrail)
- **Date:** 2026-12-07
- **Issue:** [#40](https://github.com/himanshu-systems/nats-studio/issues/40)
- **Amended by:** [ADR-0023](./0023-identity-capability-discovery.md)

> **Amendment (2026-12-09).** [ADR-0023](./0023-identity-capability-discovery.md)
> now decides where a session's permissions come from: `$SYS.REQ.USER.INFO`
> first (verified on NATS 2.15.3 to answer for password, token and NKey users
> too), then the JWT claims, then "unknown". It supersedes §3.2 (JWT-only
> resolution) and §3.3 (probe subjects). This ADR keeps only the
> **guardrail**: the per-profile authority (`READ` / `WRITE` / `READ_WRITE`)
> can narrow what the server allows but never widen it, enforced by the
> `require(state, conn, OpClass)` check in `ns-ipc` (§3.4) over the command
> classification in §4. The body below still reads as originally proposed
> and will be rewritten when the guardrail is implemented.
- **Touches frozen crates:** `ns-types` (new enum + DTO fields), `ns-core` (new port) — requires `APP_SCHEMA_VERSION` bump on merge of the implementation.

## 1. Context

Every NATS Studio user can do everything: publish, create/delete/purge
streams, delete KV keys and objects, ack/nak/term, and so on. Teams want a
**view-only** mode for observers and auditors, and a clear signal in the UI
of what the current credentials are allowed to do, instead of a cryptic
broker error after the fact.

Issue #40 proposes three authorities — `READ`, `WRITE`, `READ_WRITE` —
resolved per connection from the user JWT or a profile override, enforced in
both the Rust command layer and the React UI.

### 1.1 Facts about the current code that shape this decision

| Assumption in the issue | Reality (as of `main` @ 0.3.0) | Consequence |
|---|---|---|
| Profiles need a storage migration for an `authority` column | `connection_profile` stores the profile as a JSON `data` column (`ns-storage/src/db.rs`) | A new `Option` field with `#[serde(default)]` is backward-compatible; **no migration**. |
| `AuditAction` exists and gets two new variants | There is no audit log yet (no `AuditAction`/`AuditSink` in any crate) | Audit is **out of scope** here; this ADR only reserves the event shapes (§5.6). |
| "Generate NKeys", "issue JWTs", "reveal secrets", "Dead Letters", "Certs" have commands to gate | None of these commands exist; the IPC surface is the 49 commands in `apps/desktop/src-tauri/src/commands.rs` | The command classification (§4) covers exactly the commands that exist; new commands must declare a class when added (§5.4). |
| `ErrorCode::PermissionDenied` | Already exists in `ns-types/src/error.rs` | Reuse it; no new error code. |
| JWT inspection lives in `ns-security` | `ns-security::creds` already parses `.creds` into JWT + seed; no claim decoding yet | Add claim decoding (base64url + JSON, **no** signature verification) to `ns-security`. |
| Subject wildcard matching is available | `ns-subject` is an empty stub | Implement `*` / `>` matching in `ns-subject` (needed to evaluate JWT allow/deny lists). |

## 2. Threat model — what this is, and what it is not

NATS Studio is a **single-user desktop app**. The person at the keyboard
owns the SQLite database, the keychain entries and the binary. Therefore:

1. **App-side authority is a UX and safety guardrail, not a security
   boundary.** It prevents accidents (purging a production stream while
   "just looking") and explains capability up front. The **security
   boundary remains the NATS server**, which enforces the JWT / account
   permissions regardless of what the app does.
2. Consequently, a profile override may only **narrow** what the
   credentials allow, never widen it. Letting a locally editable field
   *grant* `WRITE` over a JWT that denies it would be meaningless at best
   (the server rejects the publish) and misleading at worst.
3. Nothing here protects against a malicious local user; that is an
   explicit non-goal (consistent with `xc-security-model.md` §1.4).

## 3. Decision

### 3.1 Authority model

Add to `ns-types`:

```rust
#[typeshare]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UserAuthority { Read, Write, ReadWrite }
```

and an **optional** `authority: Option<UserAuthority>` on
`ConnectionProfile` / `ConnectionProfileInput` (absent = "derive"). The
**effective** authority of a live connection is exposed on
`ConnectionSummary` / `ConnectionStatusDto` as
`authority: UserAuthority` plus `authority_source: AuthoritySource`
(`Jwt | ProfileOverride | Default`) so the UI can explain *why*.

Authority is **per connection session**, not per app user. There is no
in-app login screen: "logging in under an account" *is* connecting with that
account's credentials (`.creds`, JWT + seed, NKey, user/password, token —
`.creds`/JWT/NKey landed with #38).

### 3.2 Resolution (on every successful connect / reconnect)

```
derived  = from_jwt_claims(jwt)        if auth is Creds or Jwt
         = ReadWrite                   otherwise (no claims to inspect)
override = profile.authority           (optional)
effective = override.map(|o| min(o, derived)).unwrap_or(derived)
```

where `min` is the lattice meet: `ReadWrite ≥ {Read, Write}`, and
`min(Read, Write)` is undefined → **reject the profile on save** with
`InvalidArgument` ("override WRITE is not permitted by these credentials").

For user/password, token and NKey-only auth there are no claims, so
`derived = ReadWrite` and the override is the only input. This is honest:
the app genuinely does not know, and the server still enforces.

### 3.3 Deriving authority from JWT claims — per *operation class*, not raw pub/sub

The issue's heuristic ("publish denied ⇒ READ, subscribe denied ⇒ WRITE")
**does not work for NATS**, because nearly every read in this app is itself
a *publish*: listing streams, fetching messages, reading a KV key or
fetching from a consumer are all requests to `$JS.API.…` / `$KV.…`
subjects. A view-only JWT must allow those publishes.

Instead, decode `nats.pub` / `nats.sub` allow/deny lists from the user
JWT and evaluate them (with `ns-subject` wildcard matching, deny wins) against
a **fixed set of probe subjects per operation class**:

| Class | Representative probe subjects (publish unless noted) |
|---|---|
| **read** | `$JS.API.INFO`, `$JS.API.STREAM.LIST`, `$JS.API.STREAM.INFO.*`, `$JS.API.CONSUMER.INFO.*.*`, `$JS.API.DIRECT.GET.*`; subscribe `_INBOX.>` |
| **write** | `$JS.API.STREAM.CREATE.*`, `$JS.API.STREAM.DELETE.*`, `$JS.API.STREAM.PURGE.*`, `$JS.API.CONSUMER.CREATE.*`, `$KV.*.>` (put), plus "can publish to some non-`$` subject" |

`read` allowed ∧ `write` allowed → `ReadWrite`; only read → `Read`; only
write → `Write`; neither → `Read` with a warning banner (the connection is
almost unusable; the server will tell the truth on each call).

Probes are a **best-effort classification** of what the UI should offer,
not a proof. Account-level limits, imports/exports and server-side
`allow_responses` can still make individual calls fail; those failures
surface as they do today.

### 3.4 Enforcement — two layers, one source of truth

**Backend (authoritative within the app).** A single guard in the command
layer, not scattered checks:

```rust
// ns-ipc
pub async fn require(state: &AppState, conn: &str, class: OpClass) -> Result<(), IpcError>
```

returns `ErrorCode::PermissionDenied` with a human message
(`"This connection is READ-only (from its JWT). Purging a stream needs WRITE."`).
Every connection-scoped command calls it first.

**Frontend (presentation only).** `useAuthority(connectionId)` reads the
effective authority from the existing connection summary query (no new
IPC call). Write controls render **disabled with a tooltip** explaining the
source, rather than hidden, so users understand why. Read-only panels are
**not hidden** for `WRITE` sessions in v1 — see §6, open question 1.

## 4. Command classification (all 49 existing commands)

| Class | Commands |
|---|---|
| **none** (app-level, not connection-scoped) | `app_info`, `app_health`, `settings_get`, `settings_update`, `log_query`, `connection_list_profiles`, `connection_create_profile`, `connection_update_profile`, `connection_delete_profile`, `connection_connect`, `connection_disconnect`, `connection_list`, `connection_get_status`, `connection_ping`, `saved_requests_list`, `saved_requests_create`, `saved_requests_update`, `saved_requests_delete` |
| **read** | `pubsub_subscribe`, `pubsub_unsubscribe`, `js_list_streams`, `js_get_stream`, `js_list_consumers`, `js_fetch_messages`¹, `js_get_messages`, `monitor_varz`, `monitor_connz`, `js_list_buckets`, `js_kv_keys`, `js_kv_get`, `js_list_object_buckets`, `js_list_objects`, `js_get_object`, `js_object_get_file` |
| **write** | `pubsub_publish`, `pubsub_request`², `js_create_stream`, `js_delete_stream`, `js_purge_stream`, `js_create_consumer`, `js_delete_consumer`, `js_delete_message`, `js_kv_put`, `js_kv_delete`, `js_kv_create_bucket`, `js_delete_object`, `js_object_create_bucket`, `js_object_put`, `js_object_put_file` |

¹ Pull-fetch is classified **read**; the Ack/Nak/Term actions that follow
are publishes to the reply subject and therefore require **write** — they
need a dedicated check where the ack is sent.
² Request/Reply publishes a request, so it is **write**.

Profile and saved-request management are **app-level** (class none): they
happen before any session exists, so a session authority cannot gate them.
Locking down profile editing for shared installs would need an *app-level*
lock (e.g. an OS-protected setting) and is deferred (§6, open question 2).

## 5. Implementation plan (incremental, each step shippable)

1. `ns-subject`: subject wildcard matcher (`*`, `>`), fuzz/property tests.
2. `ns-security`: `decode_user_claims(jwt) -> UserPermissions` (base64url
   payload, serde JSON; **no** signature verification — the server already
   verified it), and `derive_authority(&UserPermissions) -> UserAuthority`
   using §3.3 probes. Unit tests with fixture JWTs from `nsc`.
3. `ns-types`: `UserAuthority`, `AuthoritySource`, `OpClass`; optional
   `authority` on the profile DTOs; `authority` + `authority_source` on
   connection summary/status. Run `cargo xtask gen-types`; bump
   `APP_SCHEMA_VERSION`.
4. `ns-connection`: resolve on connect/reconnect (§3.2); validate override
   on profile save; store effective authority in the `ConnectionHandle`.
5. Commands: add the `require` guard; a test asserts **every** command in
   `generate_handler!` has an explicit class (so new commands can't forget).
6. Frontend: `useAuthority`, disabled-with-tooltip write controls, an
   authority badge on the connection chip, override selector in the
   profile form (only offers values ≤ derived).
7. Audit (later, once an audit log exists): `AuthorityResolved` on connect,
   `AuthorityDenied` on each guard rejection.

Integration tests use `ns-testkit`'s embedded `nats-server` in operator mode
with three users (read-only, write-only, full) and assert both the derived
authority and that the guard rejects before the broker is contacted.

## 6. Open questions (need a maintainer decision before step 3)

1. **Should `WRITE`-only sessions hide read panels?** The issue says yes.
   Proposed: no for v1 — a write-only user still benefits from seeing stream
   names to target, and hiding panels makes the app look broken. Revisit
   with real write-only users.
2. **App-level lock for profile editing on shared installs?** Out of scope
   here; needs its own ADR (where the lock lives and who can unlock it).
3. **Default for non-JWT auth** (`user/password`, `token`, `NKey`):
   proposed `ReadWrite` (current behaviour, no surprise on upgrade) — or
   should new profiles default to `Read` until the user opts in?

## 7. Alternatives considered

- **Server-side permissions only** — already the real boundary, but gives
  poor UX (errors after the click) and no up-front explanation.
- **Full RBAC with custom roles** — over-engineered for a desktop client;
  the three-level lattice can be extended later without breaking the wire
  format (new enum variants).
- **Raw pub/sub heuristic from the issue** — rejected, see §3.3: it would
  classify every read-only JetStream user as unable to read.
- **Letting the profile override widen authority** — rejected, see §2.

## 8. Consequences

- Positive: clear, explainable capability per connection; accidental
  destructive actions blocked for observers; one guard and one
  classification table, testable for completeness.
- Negative: claim-based derivation is heuristic (§3.3); every new command
  must be classified; the frozen `ns-types` changes require a schema bump.
