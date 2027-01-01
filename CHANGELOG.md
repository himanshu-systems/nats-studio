# Changelog

All notable changes to this project are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.2] - 2027-01-01

- Mark a connection as Production, and type a name before anything there is
  deleted or purged.
- A simpler TLS form: the client certificate fields are now optional and tucked
  away.
- A security update for the D-Bus library used on Linux.

### Added

- **Environment labels.** Mark a connection Development, Staging or Production.
  Production is shown on every page. Deleting, purging, terminating, editing
  a stream, replacing a stored object, or acknowledging on a work-queue or
  interest stream asks you to type the name first.

### Changed

- The client certificate and key fields sit under **Mutual TLS (optional)**, so
  a normal TLS connection only asks for the CA certificate (#114).

### Fixed

- The purge dialog no longer closes when its own padding is clicked.

### Security

- Updated `zbus` for RUSTSEC-2026-0740 and RUSTSEC-2026-0752.

## [0.6.1] - 2026-12-27

- A quieter look for the app and the website, set in IBM Plex.
- One text size for the whole app, with zoom and side panels that behave.
- Updates show their progress, and you choose when to restart.
- Everything made for 0.6.0, which was never published: colour themes, the
  Subject Checker, consumer pause and resume, and Key-Value history.

### Added

- **A check for a newer version when the app starts.** The sidebar says when
  there is one, and nothing downloads until you ask. It can be turned off in the
  version dialog.

### Changed

- **A quieter look.** Flat panels, tighter corners, no all-capitals labels, icon
  tiles or pill badges. Counts and results read as sentences, and wildcards are
  picked out in subjects. IBM Plex Sans and Plex Mono are now the default fonts;
  Inter and JetBrains Mono are still in Appearance.
- **Appearance is reorganised** into Theme, Text and Layout tabs.
- **One text size for the whole app** (90% to 130%) replaces the size for code
  only: menus, tables, subjects, payloads, charts and tooltips scale together.
- **Zoom** (80% to 150%) replaces the interface size presets, and works from
  the keyboard too: Ctrl or ⌘ with +, - and 0.
- **The sidebar** shrinks to icons with Ctrl or ⌘ B, or by dragging its edge.
  It no longer jumps while it narrows, and keeps the version button.
- **Side panels** (Appearance, the page guide and the create and edit forms)
  slide in below the title bar, so the window can still be moved and closed.
  Escape closes only the one on top.
- On macOS and Windows the title bar follows light or dark mode.
- **Updating is in two steps:** Download update, then Restart and update when
  it suits you. The dialog and the sidebar show how far it has got (a percentage
  only when the size is known), say when data has stopped arriving, and tell a
  failed download, install or restart apart. Release notes show only what
  changed.

### Fixed

- At large text sizes and in small windows, numbers no longer wrap, drop-downs
  are no longer cut off and the page title stays readable.
- With many saved connections, the Connections page no longer scrolls into
  empty space.
- Dead Letters can no longer end up listening twice, which listed each message
  twice.
- Closing the version dialog during a download no longer loses track of it.
  Opening it again offered to check once more and could start a second download.
- Lists no longer say there is nothing there (no streams, consumers, buckets,
  keys, objects, messages or clients, or nothing matching the filter) while they
  are still being read, or after reading them failed. They say they are loading,
  or show the error.
- Dead Letters no longer says it is listening when it could not subscribe.

## [0.6.0] - 2026-12-25

Not published. These changes reach users in 0.6.1.

### Added

- **Themes and appearance settings.** A new button in the top bar opens
  Appearance: eight colour themes (Studio, Graphite, Midnight, Ocean, Forest,
  Plum, Sand and High contrast), each in light and dark; an accent colour from
  six presets or any colour you pick, adjusted where needed so text stays
  readable; an interface size from 90% to 125%; and a reduce-motion switch.
  The choice is kept on this computer.
- **Fonts and text settings**, in Appearance. The fonts now ship with the app:
  Inter, IBM Plex Sans or Atkinson Hyperlegible for the interface, and
  JetBrains Mono, Fira Code, IBM Plex Mono or Source Code Pro for subjects,
  keys and payloads, or your system's own. Set the code text size (13, 14 or
  16 px), turn ligatures on, and wrap long payload lines.
- Write times as local time, with milliseconds, or as ISO 8601 (UTC).
- Reopen the last page when the app starts (off unless you turn it on). The
  sidebar stays collapsed or open as you left it.
- Recently used suggestions. Every subject field offers the subjects you used
  lately, newest first (remove one with × or Shift+Delete), and the queue group
  field does the same. Stream, bucket and consumer dropdowns list your recent
  picks first, and pages reopen on the one you used last. Only names are
  remembered, never message bodies or headers.
- A filter box above the Key-Value and Object Store lists.
- **Subject Checker.** Type a subject or a pattern and see who would get it:
  connected subscribers with their queue groups, the streams that store it, and
  the consumers that would deliver it. Subscribers come from the server's
  monitoring endpoint, so only clients of the server you're connected to are
  listed.
- **Pause and resume consumers** (NATS 2.11+). Stop a consumer's delivery for 5
  minutes up to 24 hours; it resumes by itself, or when you press Resume.
- **Key-Value history.** See the stored revisions of a key and restore an
  earlier value.
- **Key-Value watch.** Follow changes to a bucket as they happen. The feed
  shows the start of each value, and says how many changes it left out when a
  bucket is busier than the window can follow.
- **Delete a whole bucket**, in Key-Value and in Object Store.

### Fixed

- **Session replay keeps the recorded order.** It sent messages without waiting
  for the one before, so a fast replay, Instant above all, could reach the server
  out of order. Instant replay can now be paused too.
- **Publisher sends the numbers you type.** Writing a MessagePack or Protobuf
  body, integers past 2^53 were rounded. MessagePack also sent integers above
  32 bits as floating point, and turned a negative such as -3000000000 into a
  positive number.
- **Object Store dates.** Objects uploaded by Go clients, the `nats` CLI among
  them, showed as modified on `0001-01-01`: they are dated by the message that
  holds their details, which the app now reads. The date also follows your time
  format instead of being shown raw.
- **Services works on read-only connections.** Discovery also asks for
  `$SRV.SCHEMA`, which was treated as a change and refused, so the whole scan
  failed with "this connection is read-only".
- **Consumer Lab no longer treats every fetch as a harmless look.** A consumer
  that asks for no acks, or allows one delivery, never sends a fetched message
  again, yet the page said unacked messages come back, offered Ack, Nak and
  Term for no-ack consumers, and let a read-only connection fetch from both.
  The page now says what a fetch takes, read-only connections can't fetch from
  these consumers, and Nak is off on a message's last delivery.
- Services showed a service's versions in whatever order its instances replied.
- Metrics kept polling the server from pages hidden in the background when more
  than one connection was open.
- Sessions: pressing Play after Pause sent the last message a second time, and
  the confirm dialog counted the whole session when starting part way. Changing
  the speed now applies while playing. Loading a file that only looks like a
  session no longer breaks the page.
- Publisher reported "Stored … as #0" when a stream refused a message it was
  asked to confirm, for example because the stream was full. The message had
  not been stored; the refusal and its reason are now shown.
- Dead Letters' Redeliver said "redelivered" when the stream had dropped the
  copy as a duplicate, which happens to any message published with a message ID.
  The copy now goes without the headers that steer a publish, and the row says
  which sequence it was stored as, or why it was refused.
- Number boxes refilled themselves the moment they were emptied, so deleting a
  `1` and typing `25` sent 125 messages, or fetched 100. They can now be cleared
  and retyped.
- Consumer Lab said a terminated message would not reach "this or any other
  consumer". Acks are per consumer: other consumers still get it, and only a
  work-queue stream deletes it. The dialog now says which applies.
- Consumer Lab left earlier messages looking undecided after an ack under ack
  policy "all", which settles them too.
- Request–Reply and Saved Requests kept the previous reply on screen under a
  request that had just failed, so it read as that request's answer.
- Request–Reply accepted a timeout of 0, which failed at once.
- Publisher: waiting for a stream on a subject no stream stores, with a
  subscriber listening, blamed a slow stream and said the message might have
  been stored. It now says nothing stores the subject.
- Live Tail and the session recorder accepted a pattern such as `a.>.b`, which
  never matches anything. They now say that `>` can only be the last word.
- The message viewer's JSON tab rounded integers above 2^53, so a large ID could
  be shown as a different number. Numbers now appear exactly as sent.
- gzip and zlib messages showed only a hex dump of the compressed bytes. The
  viewer now unpacks them.
- The viewer stayed on the first message's tab, so the next message could read
  "(not valid JSON)".
- Export JSON and CSV write each payload as it was sent, not re-indented with
  its keys re-ordered.
- At some window sizes the Object Store list jumped each time the page refreshed
  itself, and during an upload, so a click could land on the wrong object.
- At the default window size an object's name was cut to a few letters and its
  size badge broke over two lines.
- A Key-Value or Object Store bucket TTL written as a duration, such as `1h`,
  created a bucket with no TTL. The TTL fields now read durations as well as
  seconds, and the bucket and key fields say what is wrong with a value instead
  of ignoring it or blaming a dot for a space.
- Copy on the JSON / CLI preview in the stream and consumer forms no longer
  saves the form. It created the stream or consumer, or applied an edit that had
  not been saved.
- Ages read in whole seconds ("20s ago", not "20s868ms ago").
- Connecting or reconnecting a server could leave the previous one active, so
  the pages went on showing, and acting on, the other server.
- The SNI name in a profile's TLS settings had no effect. It is now the name the
  server's certificate is checked against.
- A certificate problem was reported as an unreachable server. It is now a TLS
  failure that says what to change.
- A profile whose connect had failed offered to "reconnect".
- A bucket with many thousands of keys or objects no longer stalls the window.
  Keys and objects are listed by name instead of by last write.
- NATS's internal subjects (`$KV.`, `$O.`) are only suggested once you type `$`.
- **Leaving the app running could end in a frozen or blank window.**
  - If the window's web process dies, for instance when it runs out of memory,
    the window now reloads itself (Linux and Windows; macOS already did), back
    on the page you were on.
  - A very busy subject could push memory into gigabytes. The backend now
    stops sending when the window falls behind, and the page says how many
    messages weren't shown.
  - Live Tail keeps at most 1,000 messages or 32 MB, and redraws a few times a
    second instead of once per message.
  - Session recording stops by itself at 20,000 messages or 64 MB instead of
    growing until the window gives up.
  - A monitoring address that stops answering is now reported as unreachable,
    instead of the figures quietly freezing.
- A dropped connection that reconnected had cleared the page you were on:
  captured messages, subscriptions and half-typed input now stay.
- An error on one page no longer blanks the whole window. Opening a consumer's
  Config tab could do that.
- Pages kept in the background stay with their own connection, stop asking the
  server for data until you return, and are released when it is closed.
- Reloading the window no longer leaves its subscriptions running.
- In a small window some buttons, such as Send request and Create bucket, were
  out of reach, and the Key-Value and Object Store lists were squashed.
- A consumer with several filter subjects was shown as having none.
- Key-Value no longer replaces an unsaved edit when the key changes underneath
  it.
- Long key and object lists are no longer cut off at the bottom of the window.
- Streams, consumers and buckets are listed by name. They arrived in reverse
  order, so pages opened on the last one.
- A stream or bucket deleted elsewhere no longer stays on screen as if it still
  existed: the page says so and moves to another.
- Escape on an open drop-down or suggestion list closes just that list. It also
  closed the form around it, losing what had been typed.
- A drop-down's search box now has the keyboard the first time it opens, and a
  drop-down without one answers to the arrow keys.
- The overview says "1 JetStream API request", not "1 JetStream API requests".

## [0.5.0] - 2026-12-22

### Added

- **Read-only and write-only connections** (#40). A connection profile has a
  new Access setting. Read-only turns off publishing, request-reply, acks and
  every create, edit, delete and purge. Write-only keeps stream, consumer,
  bucket and key names listed, but turns off message contents, values, files,
  Live Tail and monitoring. The backend refuses, and the buttons are disabled
  with the reason. This guards against mistakes; it can only narrow what the
  server allows. Existing profiles stay read and write.
- **Overview: try your access on the server.** Enter a subject and press
  Try subscribing or Try publishing: the app really does it and shows what the
  server answered, next to what your permissions predicted ("Refused, as your
  permissions say"). A subscription only counts when the whole of it is
  inside an allowed subject, as the server checks it. The publish try sends one
  empty message marked with the header `Nats-Studio-Check: access`.
- **"What is this?" on every page.** A button in the top bar opens a short
  guide to the page in front: what it's for, when to use it, a first thing to
  try step by step, and the NATS words it uses, explained the same way
  everywhere.
- **Publisher shows the message as it will be sent.** Message 1 appears
  beside the form with its subject, final headers (a Content-Type Studio
  adds is marked), the body (pretty JSON, or a hex dump for binary formats)
  and its size against the server's `max_payload`. Copy it as a
  `nats pub` command.
- **Publisher checks the subject before sending.** It refuses wildcards,
  spaces and empty parts with the reason, suggests subjects from your
  streams, says which stream stores the subject (or that only current
  subscribers receive it), and warns when your user may not publish there.
- **Publisher can wait for a stream to store each message**, then shows
  the stream and sequence numbers (`Stored in ORDERS as #42`), with a link
  to browse the stream. Each send, failed ones included, stays in a Sent list
  with its timing and what to do about an error, and can be loaded back into
  the form. Bursts show progress and can be stopped; Ctrl+Enter sends.
- **Metrics lists each client with its live traffic**: messages and bytes
  per second in and out, subscriptions, pending bytes (a warning well before
  the slow-consumer cut-off) and round trip, busiest first, sortable and
  filterable. Expand a client for its address, library, TLS, idle time and
  the subjects it subscribes to. This app's own connection is marked. Pause
  freezes the page.
- **Overview says who you are on the server and what you may do.** It asks
  the server (`$SYS.REQ.USER.INFO`, NATS 2.10 and later) and shows the user
  and account, the subjects you may publish and subscribe to (JetStream API
  and internal subjects folded under a count), any denied subjects, and when
  the credentials expire. Below that, what this means in the app: see
  streams, read stored messages, create consumers, create or delete streams,
  get replies. Anything refused names the permission it needs, such as
  publish on `$JS.API.STREAM.CREATE.*`. When the server won't say (an older
  server, or a user without that permission), the page gives the reason.
  Asked again after every reconnect, since a config reload can change
  permissions.
- **Permission refusals fail at once and name the subject.** When the server
  refuses a JetStream call, a request, a subscription or a publish, the app
  now says so within about a round trip, naming the refused subject (for
  example `$JS.API.STREAM.CREATE.ORDERS`), instead of waiting for a timeout
  and showing a generic error. A refusal that fails nothing else, such as a
  denied create beside a list, no longer affects the other call. Refusals no
  call was waiting for (one ack inside "Ack all") appear as a notice.
  Interactive publishes wait 300 ms for a refusal before reporting success,
  since core NATS never acknowledges a publish. See ADR-0023.
- **Inbox prefix** in the connection profile, for users who may only
  subscribe under a team prefix such as `_INBOX_team`. Without it no reply
  can reach such a user; the app now says exactly that instead of timing out.
- **Reconnects show in the connection status** (`Reconnecting`, then
  `Connected` with refreshed server info). A connection whose credentials
  stop working while reconnecting turns `Failed` with the reason.
- **Secured cluster for demos and as a deployment template.** The 3-node
  cluster now refuses anyone without credentials the admin issued.
  `deploy/nats/access/access.sh` adds users (password or NKey) with a role
  (`admin`, `developer`, `readonly`, `system`, defined in `roles.conf`),
  changes passwords and revokes users. Each change is checked by
  `nats-server` and applied by a reload, without a restart. Passwords are
  stored as bcrypt hashes, NKeys as public keys, and the secrets stay out of
  git. Nodes need a password to join the cluster. Monitoring ports and the
  open dev broker now listen on this machine only. Runbook, demo and
  production checklist: `deploy/nats/access/README.md`.
- Dev broker fixture users for access control: `readonly`, `nouserinfo`,
  `teaminbox`, `denylist`, `responder`, and a `PARTNER` account whose
  exports `APP` imports (`deploy/nats/accounts.conf`).
- **Overview shows the JetStream account and what the server supports.**
  Storage, memory, stream and consumer usage against the account's limits,
  the JetStream API level and domain, and API error count, from
  `$JS.API.INFO`. A "Newer server features" list shows which 2.11+ features
  (message tracing, consumer pause, priority groups, per-message TTL,
  counters, schedules, consumer reset, …) this server supports, and the
  version needed for the rest. New features check the same capabilities
  before offering a control, since servers from 2.12 on reject request
  fields they don't know.
- **Dev broker upgraded to NATS 2.15** with a system account, `app` /
  `limited` / `sys` users and an optional 3-node cluster
  (`--profile cluster`). Linux setup steps added to CONTRIBUTING.
- **Edit streams and consumers.** An Edit button on each stream and durable
  consumer opens the form prefilled with the current settings. Settings
  the server never lets change (stream name and storage, retention to or
  from work queue; consumer ack and deliver policy, start point, pull or
  push) are locked with the reason shown. Before saving you see each
  changed field and its consequences, such as how many messages a lowered
  limit deletes right away. Edits keep settings Studio doesn't show yet
  (sources, mirror, deny-delete, TTLs, compression, metadata, backoff),
  and an edit never creates a consumer by mistake.
- **Subject suggestions in Live Tail.** As you type, the subject box
  suggests subjects that actually hold messages in your streams (with
  message counts), stream subject filters, push consumers' deliver
  subjects and your recent subjects. Typing `orders.` offers each branch
  one level down (`orders.eu.>`, `orders.us.>`) with the messages under
  it; typing a wildcard lists what it would receive. Keyboard: arrows,
  Enter/Tab to pick, Escape to close.
- Consumers: set **max ack pending** when creating or editing, and the
  Config tab and JSON export now include max deliver, ack wait, max ack
  pending, queue group and the exact start point.

### Fixed

- **The app no longer zooms like a web page.** Ctrl/⌘ with + - 0,
  Ctrl+scroll and touchpad or touch-screen pinch used to zoom the whole window
  (on Linux, WebKitGTK did it before the page could stop it). The app now
  stays at 100%.
- **Publisher no longer calls valid JSON invalid.** Any template with a
  `{{placeholder}}` was reported as invalid JSON. The check now reads the
  template with placeholders as values, gives the line and column of a real
  mistake (click it to jump there), and catches a placeholder outside quotes
  that won't fill in as a JSON value, such as a bare `{{uuid}}`.
- **Publisher fills in placeholders in header values**, so
  `Nats-Msg-Id: {{uuid}}` sends a new id per message instead of the literal
  text. A name has one value per message, so a `{{uuid}}` in a header and in
  the body match. Prettify no longer rounds big numbers.
- **Publisher templates remember their body format.** A MessagePack,
  Protobuf or hex template loads back in its format, and Saved Requests
  sends it encoded as the Publisher would.
- **Publisher says what it ignores**: placeholders that aren't defined
  (with a one-click "Add it as a variable"), and header lines without a
  colon.
- **Metrics no longer shows another server's numbers as this one's.** When
  the assumed monitoring URL (host plus port 8222) answers as a different
  server, its numbers are hidden and the page offers to set the URL; a URL
  set on purpose is shown with the server it really is.
- **Overview no longer shows another server's numbers.** The monitoring URL
  is guessed from the server's host with port 8222, so a profile on the
  secured cluster (`127.0.0.1:4223`) showed the dev broker's traffic and
  clients under "Monitoring ✓". The Overview now checks that the endpoint
  answers as the connected server; when it doesn't, Health says which
  server it found and offers "Set monitoring URL", and the numbers stay
  hidden.
- **Revoked credentials no longer retry forever.** When the server rejected
  a reconnect (a removed user, a changed password), the client tried again
  every few seconds until the app quit. It could even land on another server
  it had heard of. The connection now turns `Failed` ("the server rejected
  the credentials") and stops.
- **Disconnecting no longer hangs while the server is unreachable.** It
  waited for the server to come back; it now gives up after 2 seconds.
- **Connect errors say what failed.** A wrong password showed as "Timed out
  reaching the server" and was offered for retry; so did an unreachable host
  and a failed TLS handshake. They are now `AUTH_FAILED` (not retried),
  `IO` and `TLS_ERROR`, each with its own explanation.
- **Message Browser showed nothing for streams with deleted ranges.** It
  fetched one sequence at a time, so a work-queue stream whose middle had
  been consumed (or a limits stream with many deletes) took one request per
  missing sequence: 10,000 for a 10,000-message gap, minutes over a
  network. It now asks the server for the next existing message, so a page
  is at most 50 requests, and real errors are shown instead of an empty
  list. Empty work-queue and interest streams now say why they're empty.
- **Consumer Lab fetched nothing with no explanation** once a pull
  consumer's unacked messages reached its max ack pending, even with
  messages still queued. It now says delivery is paused, how many are
  waiting for an ack, and what to do.
- **Push consumers with a queue group showed no messages in Live Tail.**
  The server only delivers to that group; "Watch in Live Tail" now
  subscribes with it.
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
- **New app icon and logo.** The NATS lettering is solid instead of cut out
  of the tile, so whatever is behind the icon no longer shows through it. The
  sidebar and About dialog show the same mark.
- **Connections redesigned.** Saved connections are one list showing each
  one's status, address, login and TLS; the selected one opens beside it
  with the action its state calls for (Connect, Make active, Open overview,
  Try again, Disconnect). A failed connection says what went wrong and what
  fixes it: a rejected login points at the profile, since retrying won't
  help; an unreachable server points at the host, port and firewall. The
  detail also shows the session (server, cluster, version, client ID,
  largest message size, the logged-in user), the saved settings, and a
  `nats context save …` command to copy for the same connection in the
  CLI. Profiles can be duplicated (another user on the same server), take
  several server addresses, check each address as you type, and offer
  "Save and connect". Deleting a profile closes its open connections.
- **Overview redesigned around the session.** A strip of facts (address,
  server, cluster, version, client ID, round trip) heads the page, then
  who you are, health, JetStream (account usage and the largest streams,
  which open in Streams), server activity and server features. The client
  table marks this app's own connection and shows the round trip the server
  measures. The "Round-trip" chart is gone: it timed a local flush, not a
  trip to the server. A failed or reconnecting connection is explained on
  the page instead of "No active connection".
- **Traffic charts plot against real time.** The axis is labelled
  `-1m … now`, so a chart no longer stretches while it fills up, and a
  missed poll shows as a gap instead of a straight line across it. Hovering
  shows a crosshair with each line's value at that moment. Curves no longer
  overshoot (a spike can't dip below zero). Axis labels have their own
  margin instead of sitting on the line, and the second line ("out") is
  dashed, so both stay visible when they're equal.
- **Consumer Lab message list is compact, with a large pane for the
  selected message.** Fetched messages are two-line rows (sequence, subject,
  delivery count, decision, payload preview); the selected one shows its
  full payload and headers beside them, with Ack / Nak / Term on top.
  After a decision the next undecided message is selected; ↑/↓, A and N
  work from the list.
- Consumer Lab redesign: a consumer card with queued, awaiting-ack (against
  max ack pending), redelivered and ack-wait figures; a labeled batch
  control; **Ack all**; and a plain-language note whenever a fetch returns
  fewer messages than asked for.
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

[Unreleased]: https://github.com/himanshu-systems/nats-studio/compare/v0.6.2...HEAD
[0.6.2]: https://github.com/himanshu-systems/nats-studio/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/himanshu-systems/nats-studio/compare/v0.5.0...v0.6.1
[0.6.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.5.0...a28a33a
[0.5.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/himanshu-systems/nats-studio/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/himanshu-systems/nats-studio/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/himanshu-systems/nats-studio/releases/tag/v0.1.0
