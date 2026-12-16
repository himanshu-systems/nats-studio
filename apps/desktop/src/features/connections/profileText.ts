import type { ConnectionAuth, ConnectionProfile } from "@bindings";

/** Server URLs typed with commas, spaces or line breaks between them. */
export function parseServerList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const SCHEMES = ["nats", "tls", "ws", "wss"];

interface ParsedUrl {
  scheme: string;
  explicitScheme: boolean;
  userInfo: string;
  host: string;
  port: string | undefined;
}

function parseUrl(raw: string): ParsedUrl {
  const url = raw.trim();
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(url);
  const scheme = (m?.[1] ?? "nats").toLowerCase();
  const rest = (m ? m[2] : url) ?? "";
  const authority = rest.split(/[/?#]/)[0] ?? "";
  const at = authority.lastIndexOf("@");
  const userInfo = at >= 0 ? authority.slice(0, at) : "";
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  let host = hostPort;
  let port: string | undefined;
  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    host = end > 0 ? hostPort.slice(0, end + 1) : hostPort;
    const after = end > 0 ? hostPort.slice(end + 1) : "";
    if (after.startsWith(":")) port = after.slice(1);
  } else if (hostPort.includes(":")) {
    host = hostPort.slice(0, hostPort.lastIndexOf(":"));
    port = hostPort.slice(hostPort.lastIndexOf(":") + 1);
  }
  return { scheme, explicitScheme: Boolean(m), userInfo, host, port };
}

/** Why a server URL can't be used, or null. */
export function serverUrlError(raw: string): string | null {
  const { scheme, userInfo, host, port } = parseUrl(raw);
  if (!SCHEMES.includes(scheme)) return `"${scheme}://" isn't a NATS address: use nats://, tls://, ws:// or wss://.`;
  if (userInfo) return "Put the user and password under Authentication: the address is saved as plain text.";
  if (host === "") return "The address needs a host, as in nats://host:4222.";
  if (port !== undefined && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    return `"${port}" isn't a port: use a number from 1 to 65535.`;
  }
  return null;
}

/** The first problem in a list of server URLs, or null. */
export function serverListError(text: string): string | null {
  const servers = parseServerList(text);
  if (servers.length === 0) return "Enter the server's address, as in nats://host:4222.";
  for (const s of servers) {
    const err = serverUrlError(s);
    if (err) return servers.length > 1 ? `${s}: ${err}` : err;
  }
  return null;
}

/** `127.0.0.1:4223`: the scheme is shown only when it isn't plain nats://. */
export function displayAddress(url: string): string {
  const { scheme, explicitScheme, host, port } = parseUrl(url);
  const hostPort = port ? `${host}:${port}` : host;
  return explicitScheme && scheme !== "nats" ? `${scheme}://${hostPort}` : hostPort;
}

/** Whether every address is this machine, where plain text never crosses a network. */
export function isLoopbackOnly(servers: string[]): boolean {
  return (
    servers.length > 0 &&
    servers.every((s) => {
      const host = parseUrl(s).host.toLowerCase();
      return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
    })
  );
}

/** Whether the profile's connection is encrypted, by its TLS setting or a tls:// or wss:// address. */
export function usesTls(profile: Pick<ConnectionProfile, "servers" | "tls">): boolean {
  return Boolean(profile.tls?.enabled) || profile.servers.some((s) => /^(tls|wss):\/\//i.test(s.trim()));
}

/** How a profile logs in: the method, and who when the profile names it. */
export function loginSummary(auth: ConnectionAuth): { method: string; who?: string } {
  switch (auth.kind) {
    case "userPassword":
      return { method: "password", who: auth.data.username || undefined };
    case "token":
      return { method: "token" };
    case "creds":
      return { method: "creds file", who: auth.data.credsPath.split(/[\\/]/).pop() || undefined };
    case "nKey":
      return { method: "NKey" };
    case "jwt":
      return { method: "JWT" };
    default:
      return { method: "no login" };
  }
}

/** Shell-quote one argument for a POSIX shell: bare when that is safe,
 *  otherwise in single quotes. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** A context name the nats CLI stores as a file: lower case, dashes. */
export function contextName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "") || "nats-studio"
  );
}

/**
 * The `nats context save` command that sets up the same connection in the
 * nats CLI. Secrets are never stored readable, so they appear as
 * placeholders to fill in.
 */
export function natsContextCommand(profile: ConnectionProfile): string {
  const args = ["nats", "context", "save", shellQuote(contextName(profile.name)), "--server", shellQuote(profile.servers.join(","))];
  const auth = profile.auth;
  if (auth.kind === "userPassword") args.push("--user", shellQuote(auth.data.username), "--password", shellQuote("<password>"));
  if (auth.kind === "token") args.push("--token", shellQuote("<token>"));
  if (auth.kind === "creds") args.push("--creds", shellQuote(auth.data.credsPath));
  if (auth.kind === "nKey") args.push("--nkey", shellQuote("<file holding the NKey seed>"));
  if (auth.kind === "jwt") args.push("--creds", shellQuote("<.creds file with this JWT and seed>"));
  const tls = profile.tls?.enabled ? profile.tls : undefined;
  if (tls?.caCertPath) args.push("--tlsca", shellQuote(tls.caCertPath));
  if (tls?.clientCertPath) args.push("--tlscert", shellQuote(tls.clientCertPath));
  if (tls?.clientKeyPath) args.push("--tlskey", shellQuote(tls.clientKeyPath));
  const prefix = profile.options.inboxPrefix?.trim();
  if (prefix) args.push("--inbox-prefix", shellQuote(prefix));
  return args.join(" ");
}

/**
 * Something a paste often brings along that the server will count as part of a
 * user name, password or token: spaces or a line break at either end, or the
 * quotes / backticks around it in the message it was copied from.
 */
export function pastedSecretIssue(value: string, what: string): string | null {
  if (value === "") return null;
  if (/[\r\n]/.test(value)) return `The ${what} contains a line break. It is sent exactly as typed: remove it unless it's really part of the ${what}.`;
  if (value !== value.trim()) return `The ${what} starts or ends with a space. It is sent exactly as typed: remove the space unless it's really part of the ${what}.`;
  if (/^([`'"]).+\1$/s.test(value)) return `The ${what} is wrapped in ${value[0]} marks, probably copied along with it. Remove them unless they're really part of the ${what}.`;
  return null;
}
