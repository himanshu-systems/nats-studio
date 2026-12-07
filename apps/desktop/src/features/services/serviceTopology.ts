import type { ConnInfoDto } from "@bindings";

/**
 * Links micro-service instances and endpoints to the client connections that
 * host them, using the server's `/connz?subs=1` data.
 *
 * The NATS micro protocol never reports a client's address, but every service
 * instance subscribes to its own control subjects, `$SRV.<VERB>.<name>.<id>`.
 * Finding that subscription in a connection's `subscriptionsList` therefore
 * identifies exactly which connection (IP, port, client name, account, …) runs
 * the instance.
 */

const SRV_CONTROL = /^\$SRV\.(?:PING|INFO|STATS|SCHEMA)\.([^.]+)\.([^.]+)$/;

export const instanceKey = (service: string, id: string): string => `${service}\u0000${id}`;

/** Map `instanceKey(service, id)` → the connection that subscribes to that instance's control subjects. */
export function connectionsByInstance(conns: readonly ConnInfoDto[]): Map<string, ConnInfoDto> {
  const out = new Map<string, ConnInfoDto>();
  for (const c of conns) {
    for (const sub of c.subscriptionsList) {
      const m = SRV_CONTROL.exec(sub);
      if (m) out.set(instanceKey(m[1]!, m[2]!), c);
    }
  }
  return out;
}

/**
 * Does a subscription `pattern` receive messages published to `subject`?
 * Implements NATS wildcards: `*` matches one token, a trailing `>` matches one
 * or more. A `subject` that itself contains wildcards (micro endpoints may) is
 * only matched literally, since "which subscriptions overlap a wildcard" isn't
 * what "who would receive this request" means.
 */
export function subjectMatches(pattern: string, subject: string): boolean {
  if (pattern === subject) return true;
  const subj = subject.split(".");
  if (subj.some((t) => t === "*" || t === ">")) return false;
  const pat = pattern.split(".");
  for (let i = 0; i < pat.length; i++) {
    const p = pat[i];
    if (p === ">") return i < subj.length && i === pat.length - 1;
    if (i >= subj.length) return false;
    if (p !== "*" && p !== subj[i]) return false;
  }
  return pat.length === subj.length;
}

/**
 * Every connection subscribed to an endpoint's subject: the service instances
 * themselves (usually through a queue group) plus any plain subscriber, e.g. a
 * debugging `nats sub` or a wildcard listener, that also receives its requests.
 */
export function subscribersOf(conns: readonly ConnInfoDto[], subject: string): ConnInfoDto[] {
  return conns.filter((c) => c.subscriptionsList.some((p) => subjectMatches(p, subject)));
}

/** `ip:port`, bracketing IPv6 addresses. */
export function address(c: Pick<ConnInfoDto, "ip" | "port">): string {
  return c.ip.includes(":") ? `[${c.ip}]:${c.port}` : `${c.ip}:${c.port}`;
}
