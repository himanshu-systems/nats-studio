/** What went wrong with a connection attempt, and what usually fixes it. */
export interface FailureHelp {
  summary: string;
  hint: string;
  /** `edit`: the profile is wrong, retrying won't help. `retry`: worth trying again. */
  fix: "edit" | "retry";
}

/**
 * Explain a failed or dropped connection from the message the backend gives
 * (`ConnectionSummary.lastError`, or a failed connect's error) and its error
 * code when there is one.
 */
export function explainConnectFailure(message: string, code?: string | null): FailureHelp {
  const m = message.toLowerCase();
  if (m.includes("missing credential")) {
    return {
      summary: "The profile's secret is missing.",
      hint: "Its password, token or seed isn't in the OS keychain: it was never saved, or the keychain entry was removed. Edit the profile and enter it again.",
      fix: "edit",
    };
  }
  if (m.includes("rejected the credentials") || (code === "AUTH_FAILED" && m.includes("authorization violation"))) {
    return {
      summary: "The server rejected the login.",
      hint: "No user on this server matches this login, or the user was removed or its password changed. Retrying with the same login won't help: check it with whoever runs the server.",
      fix: "edit",
    };
  }
  if (m.includes("authentication setup failed")) {
    const why = m.includes("read creds")
      ? "The creds file can't be read: check the path and that you may read the file."
      : m.includes("nkey seed")
        ? "The NKey seed isn't valid: a user seed starts with SU."
        : "The creds file, JWT or seed is malformed.";
    return { summary: "The login details can't be used.", hint: why, fix: "edit" };
  }
  // A bad certificate is reported without the word "TLS": "invalid peer
  // certificate: UnknownIssuer", "received fatal alert: CertificateRequired".
  if (m.includes("tls") || m.includes("certificate") || m.includes("fatal alert") || code === "TLS_ERROR") {
    return { summary: "The TLS handshake failed.", hint: tlsHint(m), fix: "edit" };
  }
  if (m.includes("invalid server address") || code === "INVALID_ARGUMENT") {
    return {
      summary: "The server address isn't valid.",
      hint: "Use nats://host:port, as in nats://127.0.0.1:4222.",
      fix: "edit",
    };
  }
  if (m.includes("timed out") || code === "CONNECTION_TIMEOUT") {
    return {
      summary: "The server didn't answer in time.",
      hint: "Check the host and port, that the server is running, and that no firewall drops the connection.",
      fix: "retry",
    };
  }
  if (m.includes("could not reach") || m.includes("refused") || code === "IO") {
    return {
      summary: "Couldn't reach the server.",
      hint: m.includes("refused")
        ? "Nothing is listening on that port. Check the port and that the server is running."
        : "Check the host and port, that the host name resolves, and that the server is running.",
      fix: "retry",
    };
  }
  if (m.includes("connection was closed")) {
    return {
      summary: "The server closed the connection.",
      hint: "It may have restarted or dropped this client. Connect again.",
      fix: "retry",
    };
  }
  const text = message.trim();
  return { summary: text ? text.charAt(0).toUpperCase() + text.slice(1) : "The connection failed.", hint: "", fix: "retry" };
}

function tlsHint(message: string): string {
  if (message.includes("unknownissuer")) return "No CA this profile trusts signed the server's certificate. Set the CA certificate that did.";
  if (message.includes("not valid for") || message.includes("notvalidforname")) {
    return "The server's certificate is for another name. Use that name in the address, or set it as SNI.";
  }
  if (message.includes("expired")) return "The server's certificate has expired.";
  if (message.includes("certificaterequired")) return "The server asks for a client certificate. Set one, with its key, in the profile.";
  return "Check the address scheme (tls:// or nats://), the CA certificate, and whether the server asks for a client certificate.";
}
