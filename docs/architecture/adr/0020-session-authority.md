# ADR-0020 — Per-connection access level (Read / Write / Read+Write)

- **Status:** PROPOSED, implemented
- **Date:** 2026-12-07, rewritten 2026-12-22 to describe what was built
- **Issue:** [#40](https://github.com/himanshu-systems/nats-studio/issues/40)
- **Amended by:** [ADR-0023](./0023-identity-capability-discovery.md)

## 1. Context

Teams want a view-only connection for observers, and protection against
purging a production stream while "just looking". Issue #40 asks for three
levels, `READ`, `WRITE` and `READ_WRITE`, enforced in the backend and the UI.

What the server allows a user to do is a separate question, answered by
ADR-0023 (ask the server, `$SYS.REQ.USER.INFO`). This ADR is only about what
the app itself is willing to do.

## 2. What this is, and what it is not

NATS Studio is a single-user desktop app: the person at the keyboard can edit
their own profile. So the access level is a **guardrail against mistakes, not
a security boundary**. The security boundary is the NATS server's
permissions. A level can therefore only **narrow** what the server allows,
never widen it.

## 3. Decision

### 3.1 The level

`UserAuthority` in `ns-types`, stored as an optional `authority` on the
connection profile. Absent means `ReadWrite`, so existing profiles behave as
before and need no migration (the profile is a JSON column). The additions
are backward compatible, so `APP_SCHEMA_VERSION` is unchanged.

A live connection reports its level on `ConnectionSummary`. Editing the
profile changes its open connections at once.

The level is **not** derived from JWT claims. The server already enforces
those, and ADR-0023 shows them to the user.

### 3.2 What each level may do

Operations need `Read`, `Write` or neither:

| Needs | Operations |
|---|---|
| neither | app settings, profiles, saved-request templates, connecting; listing **names and settings**: streams, stored subjects, consumers, buckets, keys, objects, JetStream account info; who you are |
| **Read** (data) | subscribe (Live Tail, recording, dead letters, discovery), message browser, pull-fetch, KV values, object downloads, `/varz` and `/connz` |
| **Write** | publish, request-reply, ack / nak / term, joining a queue group, fetching what won't be delivered again, every create, edit, put, delete and purge |

A `Read` connection has Read, a `Write` connection has Write, `ReadWrite` has
both.

Decisions behind the table:

- **A write-only connection still sees names.** The issue says "no viewing",
  but also that Write may delete and purge streams, which needs a list to
  pick from. Data is what it can't see.
- **Pull-fetch is a read**, as the issue asks, while the consumer will deliver
  the message again: it is held until the ack wait passes, so workers see it
  later. A consumer that asks for no acks, or allows one delivery attempt,
  won't, so fetching from it takes the message and needs **Write** too.
- **Joining a queue group is a write**: it takes messages from the group's
  other members.
- **Service discovery is a read.** A publish to `$SRV.PING|INFO|STATS|SCHEMA` with
  an empty body changes nothing, and is how the Services view reads them.
- **Templates and profiles are app-level.** The issue blocks their editing
  for `READ`, but the level belongs to a connection and these exist outside
  one. An app-wide lock would need its own design.
- **Metrics without a connection** is not limited: there is no profile.

### 3.3 Enforcement

`ConnectionService::require(connection_id, Access)` (`ns-connection`), called
by each command that needs `Read` or `Write` before it does anything. A
refusal is `ErrorCode::PermissionDenied`, not retriable, with a message that
names the profile setting, and is logged.

`apps/desktop/src-tauri/src/access_table.rs` lists every command with its
class. `cargo test` fails if a command registered in `generate_handler!` is
missing from the list, or its body doesn't make the check its class says.

The UI reads the level from the connection summary (`lib/access.ts`).
Controls are disabled with the reason as a tooltip, not hidden. Views that
are only data show an explanation on a write-only connection.

## 4. Not done

- Deriving a level from `.creds` / JWT claims (see §3.1).
- Audit events: there is no audit log yet. Refusals are in the app log.
- Subscriptions already running when a profile is changed to write-only are
  not stopped by the backend; the UI's views close theirs.

## 5. Alternatives considered

- **Server permissions only.** Already the real boundary, but errors arrive
  after the click, and one login shared for reading and writing can't be
  narrowed.
- **Hiding controls.** Makes the app look broken and hides why.
- **Letting the profile widen access.** Meaningless: the server refuses.
