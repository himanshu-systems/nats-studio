/**
 * "What is this page?": a plain-words guide for every page, for someone who
 * has never used NATS. Shown from the top bar. Terms are defined once in
 * GLOSSARY and pages list the ones they use, so a word always means the same.
 */

export const GLOSSARY = {
  subject: "The address a message is sent to, like orders.new. Words separated by dots; nobody has to create it first.",
  wildcard: "In a subscription, * stands for one word and > for the rest: orders.* gets orders.new but not orders.eu.new; orders.> gets both.",
  publish: "Send a message to a subject. Whoever is subscribed at that moment gets it; without a stream, nobody else ever will.",
  subscribe: "Listen on a subject (wildcards allowed) and receive every message published to it from now on.",
  request: "A message that expects an answer: the sender waits for one reply, up to a timeout.",
  jetstream: "The part of NATS that stores messages, so they survive restarts and can be read later. Plain NATS forgets a message once it's delivered.",
  stream: "A stored log of every message published to its subjects, kept until its limits (age, count, size) say to drop old ones.",
  consumer: "A reader's bookmark in a stream: which messages it has been given and which it has confirmed handling.",
  ack: "\"Done with this message.\" Until a consumer acks it, the server will send the message again after the ack wait.",
  nak: "\"Not now, send it again.\" The message is redelivered.",
  term: "\"Never send this again.\" The message is given up on, and a dead-letter advisory is published.",
  "max deliver": "How many times a consumer tries a message before giving up on it.",
  "poison message": "A message that keeps failing: redelivered until max deliver, or terminated.",
  advisory: "A notice the server publishes about itself on a $JS.EVENT… subject, such as \"this message hit max deliver\".",
  "kv bucket": "A key-value store kept in JetStream: put and get values by key, with history.",
  "object store": "Files (any size) kept in JetStream, split into chunks.",
  account: "A separate space on the server. Subjects and streams in one account are invisible to another.",
  permissions: "Which subjects a user may publish and subscribe to, set by the server's admin.",
  "monitoring endpoint": "The server's HTTP port (usually 8222) with its statistics. Separate from the client port and has no login.",
  service: "A program built with a NATS micro library that answers requests and reports itself on $SRV subjects.",
  "inbox prefix": "Where replies to your requests are addressed. Only change it when the admin gives you one.",
} as const;

export type Term = keyof typeof GLOSSARY;

export interface PageGuide {
  /** What the page is for, in one or two plain sentences. */
  what: string;
  /** Situations where this is the page to open. */
  when: string[];
  /** A first try, step by step. */
  steps: string[];
  terms: Term[];
}

export const PAGE_GUIDES: Record<string, PageGuide> = {
  overview: {
    what: "Who you are on the connected server, what you're allowed to do there, and whether the server is healthy.",
    when: ["Something is refused and you want to know why.", "You got new credentials and want to check what they allow.", "You want a quick look at the server's traffic."],
    steps: [
      "Connect to a server in Connections.",
      "Read \"Logged in as\" and the subjects you may publish and subscribe to.",
      "In \"Try it on the server\", enter a subject and press Try publishing: the server accepts or refuses it for real.",
      "Try a subject outside your permissions to see a refusal.",
    ],
    terms: ["account", "permissions", "subject"],
  },
  connections: {
    what: "Saved servers and logins. Each profile is an address plus how to log in; connect one and it becomes the active connection every other page uses.",
    when: ["You were given an address and credentials.", "A connection fails and you want to know why.", "You switch between servers."],
    steps: [
      "Press New connection and enter the address you were given (nats://host:4222).",
      "Pick how you log in: none, user and password, token, NKey or a .creds file.",
      "Save and connect. A failure says what went wrong and what to check.",
      "Open Overview to see who you are on that server.",
    ],
    terms: ["account", "permissions", "inbox prefix", "monitoring endpoint"],
  },
  streams: {
    what: "Streams store messages. Here you see each stream, how much it holds, and create, edit, purge or delete them.",
    when: ["Messages must survive a restart or be read later.", "You want to know which stream stores a subject.", "A stream is full or growing."],
    steps: [
      "Create a stream named TEST with subject test.>.",
      "In Publisher, publish to test.hello. Its message count goes up.",
      "Open Message Browser to read the stored message.",
    ],
    terms: ["jetstream", "stream", "subject", "wildcard"],
  },
  consumers: {
    what: "The readers of each stream: how far each has read, how many messages wait for it, and how many it was given but hasn't confirmed.",
    when: ["A service is falling behind.", "Messages are delivered again and again.", "You need a reader for a stream."],
    steps: [
      "Pick a stream and create a consumer (pull is the simplest).",
      "Publish a few messages to the stream's subject: Pending goes up.",
      "Open Consumer Lab to fetch and acknowledge them, and watch Pending go down.",
    ],
    terms: ["consumer", "stream", "ack", "max deliver"],
  },
  kv: {
    what: "Key-value buckets kept by JetStream: store a value under a key, read it back, see its history.",
    when: ["Configuration or state shared between services.", "Checking what a service stored."],
    steps: ["Create a bucket named config.", "Add a key timeout with value 30.", "Change it to 45 and look at its history."],
    terms: ["kv bucket", "jetstream"],
  },
  objectstore: {
    what: "Buckets of files kept by JetStream, for payloads too big for one message.",
    when: ["Services share files through NATS.", "Checking what was uploaded."],
    steps: ["Create a bucket.", "Upload a file, then download it again."],
    terms: ["object store", "jetstream"],
  },
  livetail: {
    what: "Watch messages as they're published, live. Nothing is stored: you see what's sent while you're listening.",
    when: ["Checking that a service really sends what you expect.", "Finding out what goes over a subject."],
    steps: [
      "Subscribe to demo.> (or > for everything you may see).",
      "In Publisher, publish to demo.hello.",
      "The message appears here. Click it to see headers and body.",
    ],
    terms: ["subscribe", "subject", "wildcard"],
  },
  subjectcheck: {
    what: "Type a subject and see who would get a message sent to it: who is listening now, and which streams keep it.",
    when: ["You published something and nobody reacted.", "You're not sure a stream is capturing your messages.", "Before changing a subject name."],
    steps: [
      "Type a subject such as orders.new, or a pattern such as orders.>.",
      "Press Check.",
      "Read the live subscribers, then the streams and the consumers that would deliver it.",
    ],
    terms: ["subject", "wildcard", "subscribe", "stream", "consumer", "monitoring endpoint"],
  },
  publisher: {
    what: "Write a message and send it. The preview shows exactly what goes out; the list shows what happened.",
    when: ["Testing a service by sending it a message.", "Putting test data into a stream.", "Checking you may publish to a subject."],
    steps: [
      "Type a subject such as demo.hello and a JSON body.",
      "Press Publish (Ctrl+Enter). Watch it arrive in Live Tail.",
      "Use {{uuid}} or {{seq}} in the body and send 10 messages: each gets new values.",
      "Tick \"Wait for a stream to store it\" to get the stream's confirmation.",
    ],
    terms: ["publish", "subject", "stream"],
  },
  requestreply: {
    what: "Send a request and see the reply, like calling an API endpoint over NATS.",
    when: ["Calling a service by hand.", "A request times out and you want to know why."],
    steps: [
      "Something must answer: run a service, or use the demo from Services.",
      "Enter the service's subject and a payload, then Send.",
      "The reply appears with its timing. No responder or a timeout is explained.",
    ],
    terms: ["request", "service", "inbox prefix"],
  },
  "saved-requests": {
    what: "Messages and requests you send often, saved with a name and sent with one click.",
    when: ["You repeat the same test message.", "Sharing a known request with yourself later."],
    steps: ["In Publisher, write a message and press Save as template.", "Come here and send it with one click."],
    terms: ["publish", "request"],
  },
  browser: {
    what: "Read the messages a stream has stored, page by page, and jump to any sequence number.",
    when: ["Checking that a message was stored and what it contained.", "Removing one bad message."],
    steps: ["Pick a stream.", "Click a message to see its headers and body.", "Jump to a sequence number to find a specific one."],
    terms: ["stream", "jetstream"],
  },
  consumerlab: {
    what: "Be a consumer by hand: fetch messages from a stream, then ack, nak or term each one and see what the server does.",
    when: ["Learning how acknowledgement works.", "Reproducing a stuck or repeating message."],
    steps: [
      "Pick a stream and a pull consumer (create one in Consumers).",
      "Fetch a batch.",
      "Ack one (A), nak another (N): the nak'd one comes back on the next fetch.",
    ],
    terms: ["consumer", "ack", "nak", "term", "max deliver"],
  },
  dlq: {
    what: "Messages consumers gave up on. It lists the server's notices as they happen, from when the page is open.",
    when: ["A message keeps failing and you want to find it.", "Checking whether anything is being dropped."],
    steps: [
      "Leave this page open.",
      "In Consumer Lab, term a message (or nak one past its max deliver).",
      "It appears here with its stream, consumer and number of deliveries.",
    ],
    terms: ["poison message", "advisory", "term", "max deliver"],
  },
  sessions: {
    what: "Record the messages on a subject, save the recording as a file, and play it back later at any speed.",
    when: ["Reproducing a bug with real traffic.", "Feeding a test environment with recorded messages."],
    steps: ["Record demo.> for a while.", "Save the session.", "Load it and replay: the messages are published again."],
    terms: ["subscribe", "publish"],
  },
  metrics: {
    what: "Live traffic for the whole server and for each client on it, read from the server's monitoring endpoint.",
    when: ["Finding which client sends or receives most.", "Spotting a slow consumer.", "Checking the server's load."],
    steps: [
      "Connect, then open this page. If it says nothing answers, set the monitoring URL in the profile.",
      "Publish a burst from Publisher and watch the rates move.",
      "Click a client to see what it subscribes to.",
    ],
    terms: ["monitoring endpoint", "subscribe"],
  },
  services: {
    what: "Finds programs built with a NATS micro library: each answers \"who's there\" with its name, endpoints and how many requests it handled.",
    when: ["Is my service running, and how many copies?", "Which subject does a service listen on?", "Is it failing?"],
    steps: [
      "Start a demo service: nats service serve demo-echo (from the nats CLI).",
      "Press Discover: demo-echo appears with its echo endpoint.",
      "Send a request to demo-echo.echo in Request–Reply, then Discover again: its count went up.",
    ],
    terms: ["service", "request"],
  },
};
