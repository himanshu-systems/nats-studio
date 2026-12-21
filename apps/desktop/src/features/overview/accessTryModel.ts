import { IdentitySource, type SessionIdentityDto, type SubjectPermissionDto } from "@bindings";
import { publishSubjectError } from "../messaging/publishDraft";

export type TryOp = "publish" | "subscribe";

/** What the permissions the server reported say will happen. */
export type Prediction = "allowed" | "refused" | "unknown";

/**
 * Whether permission pattern `pattern` covers every subject `subject` can
 * mean. A subscription with wildcards is only allowed when the whole of it is
 * inside an allowed pattern: `orders.*` covers `orders.new`, not `orders.>`.
 */
export function covers(pattern: string, subject: string): boolean {
  const p = pattern.split(".");
  const s = subject.split(".");
  for (let i = 0; i < p.length; i += 1) {
    const tok = p[i];
    if (tok === ">") return s.length > i;
    if (i >= s.length) return false;
    if (s[i] === ">") return false;
    if (tok !== "*" && (s[i] === "*" || tok !== s[i])) return false;
  }
  return p.length === s.length;
}

function predictOne(perm: SubjectPermissionDto | undefined, subject: string): Prediction {
  if (!perm) return "allowed";
  if (perm.allow && !perm.allow.some((p) => covers(p, subject))) return "refused";
  return perm.deny.some((p) => covers(p, subject)) ? "refused" : "allowed";
}

/** What the reported permissions predict for `op` on `subject`; unknown when the server didn't say. */
export function predict(me: SessionIdentityDto | undefined, op: TryOp, subject: string): Prediction {
  if (!me || me.source === IdentitySource.Unknown) return "unknown";
  return predictOne(op === "publish" ? me.publish : me.subscribe, subject);
}

/** Why a subject can't be tried for `op`, or null when it can. */
export function trySubjectError(op: TryOp, raw: string): string | null {
  if (op === "publish") return publishSubjectError(raw);
  const s = raw.trim();
  if (s === "") return "Enter a subject.";
  if (/\s/.test(s)) return "A subject can't contain spaces.";
  const tokens = s.split(".");
  if (tokens.some((t) => t === "")) return "A subject can't have empty parts (two dots, or a dot at the start or end).";
  if (tokens.slice(0, -1).includes(">")) return "> can only be the last part of a subject.";
  return null;
}

/**
 * A subject worth trying first: inside the first application subject the
 * user may publish to, so the first try shows something that works.
 */
export function suggestTrySubject(me: SessionIdentityDto | undefined): string {
  const allow = me?.publish?.allow ?? me?.subscribe?.allow ?? [];
  const app = allow.find((p) => !p.startsWith("$") && !p.startsWith("_"));
  if (!app || app === ">") return "demo.access-check";
  return app.replace(/\.>$/, ".access-check").replace(/^>$/, "access-check").replace(/\*/g, "test");
}

export interface TryResult {
  id: number;
  op: TryOp;
  subject: string;
  ok: boolean;
  /** The server's words when it refused, or a failure that wasn't a refusal. */
  reason?: string;
  /** Not a refusal: the try itself failed (timeout, disconnected). */
  failed?: boolean;
  predicted: Prediction;
  at: number;
}

/** One sentence comparing what happened with what the permissions say. */
export function verdict(r: TryResult): string {
  if (r.failed) return "Couldn't tell: the try itself failed.";
  if (r.predicted === "unknown") {
    return r.ok ? "The server accepted it." : "The server refused it.";
  }
  const expected = r.predicted === "allowed";
  if (r.ok === expected) return r.ok ? "Accepted, as your permissions say." : "Refused, as your permissions say.";
  return r.ok
    ? "Accepted, although your permissions say it would be refused: the server's permissions may have changed. Reconnect to read them again."
    : "Refused, although your permissions say it's allowed: the server's permissions may have changed. Reconnect to read them again.";
}

/** The header marking the message a publish try sends, so it can be told apart. */
export const TRY_HEADER = "Nats-Studio-Check";
