/** Who a message on a subject would reach: the logic behind the Subject Checker. */

import type { ConnInfoDto, ConsumerInfoDto, StreamInfoDto } from "@bindings";
import { subjectCovers, subjectsOverlap } from "../../lib/subjectMatch";
import { consumerFilters } from "../jetstream/jsModel";

/** One connected client's subscription that matches the subject. */
export interface Receiver {
  cid: number;
  client: string;
  account?: string;
  user?: string;
  subscription: string;
  queue?: string;
  /** `false` when it gets only some of a pattern's subjects. */
  all: boolean;
  /** The subscription belongs to this app's own connection. */
  isApp: boolean;
}

export interface Receivers {
  /** In this app's account: a publish from here would reach them. */
  here: Receiver[];
  /** In other accounts: they get it only if it is exported to them. */
  elsewhere: Receiver[];
}

export function findReceivers(subject: string, connections: ConnInfoDto[], appCid?: number): Receivers {
  const account = connections.find((c) => c.cid === appCid)?.account;
  const out: Receivers = { here: [], elsewhere: [] };
  for (const c of connections) {
    for (const s of c.subscriptionsDetail ?? []) {
      if (!subjectsOverlap(s.subject, subject)) continue;
      const receiver: Receiver = {
        cid: c.cid,
        client: c.name || `${c.ip}:${c.port}`,
        account: c.account,
        user: c.authorizedUser,
        subscription: s.subject,
        queue: s.queue,
        all: subjectCovers(s.subject, subject),
        isApp: c.cid === appCid,
      };
      const other = !!account && !!c.account && c.account !== account;
      (other ? out.elsewhere : out.here).push(receiver);
    }
  }
  const order = (a: Receiver, b: Receiver): number =>
    (a.queue ?? "").localeCompare(b.queue ?? "") || a.client.localeCompare(b.client) || a.cid - b.cid;
  out.here.sort(order);
  out.elsewhere.sort(order);
  return out;
}

export interface StoringStream {
  name: string;
  /** The stream's subjects that overlap the one asked about. */
  matched: string[];
  /** `false` when it stores only some of a pattern's subjects. */
  all: boolean;
}

export function findStreams(subject: string, streams: StreamInfoDto[]): StoringStream[] {
  return streams.flatMap((s) => {
    const matched = s.config.subjects.filter((pattern) => subjectsOverlap(pattern, subject));
    if (matched.length === 0) return [];
    return [{ name: s.config.name, matched, all: matched.some((pattern) => subjectCovers(pattern, subject)) }];
  });
}

/** Would this consumer of a storing stream be given the message? */
export function consumerReceives(subject: string, consumer: ConsumerInfoDto): boolean {
  const filters = consumerFilters(consumer);
  return filters.length === 0 || filters.some((f) => subjectsOverlap(f, subject));
}

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** "2 subscriptions get a copy, and one member of each of 1 queue group". */
export function describeReceivers(receivers: Receiver[], inOtherAccounts = 0): string {
  if (receivers.length === 0) {
    return inOtherAccounts > 0 ? "No client in this account is subscribed" : "No connected client is subscribed";
  }
  const direct = receivers.filter((r) => !r.queue).length;
  const queues = new Set(receivers.flatMap((r) => (r.queue ? [r.queue] : []))).size;
  const parts: string[] = [];
  if (direct > 0) parts.push(`${plural(direct, "subscription")} ${direct === 1 ? "gets" : "get"} a copy`);
  if (queues > 0) parts.push(`one member of ${queues === 1 ? "a queue group" : `each of ${queues} queue groups`} gets it`);
  const sentence = parts.join(", and ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Whether another account gets it depends on what is shared, which isn't known here. */
export function describeElsewhere(count: number): string {
  return count === 1
    ? "1 subscription in another account would get it only if the subject is shared with that account"
    : `${count.toLocaleString()} subscriptions in other accounts would get it only if the subject is shared with theirs`;
}
