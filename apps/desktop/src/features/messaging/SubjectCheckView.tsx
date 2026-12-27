import { useState, type JSX } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc } from "@bindings";
import type { ConnectionSummary, ConsumerInfoDto } from "@bindings";
import { useAccess } from "../../lib/access";
import { useInFront } from "../../lib/inFront";
import { useActiveConnection } from "../../lib/activeConnection";
import { useMonitorUrl } from "../../lib/monitorUrl";
import { subjectError } from "../../lib/subjectMatch";
import { useUiStore } from "../../lib/uiStore";
import { RequireConnection } from "../../components/RequireConnection";
import { SubjectInput } from "../../components/SubjectInput";
import { Badge, Button, EmptyState, Panel, SectionLabel, cx } from "../../components/ui";
import { Subject, Subjects } from "../../components/Subject";
import { rememberSubject } from "../../lib/subjectSuggest";
import { consumerFilters } from "../jetstream/jsModel";
import { errorMessage } from "./message";
import {
  consumerReceives,
  describeElsewhere,
  describeReceivers,
  findReceivers,
  findStreams,
  type Receiver,
  type StoringStream,
} from "./subjectCheck";

/** Subscriptions come and go; a result left on screen keeps up with them. */
const REFRESH_MS = 3000;
/** What Check reads again from the server. */
const CHECKED = [["streams"], ["consumers"], ["streamSubjects"], ["monitor", "varz"], ["monitor", "connz-detail"]];

export function SubjectCheckView(): JSX.Element {
  return <RequireConnection>{(connId) => <SubjectCheck connId={connId} />}</RequireConnection>;
}

function SubjectCheck({ connId }: { connId: string }): JSX.Element {
  const { active } = useActiveConnection();
  const qc = useQueryClient();
  const [input, setInput] = useState("");
  const [subject, setSubject] = useState<string | null>(null);
  const problem = input.trim() === "" ? null : subjectError(input.trim());

  return (
    <div className="mx-auto max-w-[900px] space-y-5 px-6 py-6">
      <form
        className="space-y-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (subjectError(input.trim()) !== null) return;
          setSubject(input.trim());
          rememberSubject(input.trim());
          // Pressing Check again means "look again", even for the same subject.
          for (const queryKey of CHECKED) void qc.invalidateQueries({ queryKey });
        }}
      >
        <span className="text-xs font-semibold text-content">Subject to check</span>
        <div className="flex items-start gap-2">
          <SubjectInput connId={connId} value={input} onChange={setInput} placeholder="orders.new" />
          <Button type="submit" icon="search" disabled={input.trim() === "" || problem !== null}>
            Check
          </Button>
        </div>
        {problem && <p className="text-xs text-danger">{problem}</p>}
      </form>

      {subject === null || !active ? (
        <EmptyState flush title="Enter a subject">
          See which connected clients are subscribed to it, which streams store it and which consumers would deliver it.
        </EmptyState>
      ) : (
        <Results summary={active} connId={connId} subject={subject} />
      )}
    </div>
  );
}

type Subscribers =
  | { kind: "blocked"; why: string }
  | { kind: "checking" }
  | { kind: "unreachable"; url: string }
  | { kind: "other"; url: string; serverName: string }
  | { kind: "ok"; here: Receiver[]; elsewhere: Receiver[]; listed: number; total: number };

function useSubscribers(summary: ConnectionSummary, connId: string, subject: string): Subscribers {
  const { url } = useMonitorUrl();
  const { readBlocked } = useAccess(connId);
  // Views stay mounted in the background: poll only while this one is in front.
  const inFront = useInFront();
  const info = summary.serverInfo;
  const varz = useQuery({
    queryKey: ["monitor", "varz", url, connId],
    queryFn: () => ipc.monitor.varz({ connectionId: connId, baseUrl: url }),
    enabled: !readBlocked,
  });
  // A monitoring URL that answers for another server would list the wrong clients.
  const otherServer = info && varz.data && varz.data.serverName !== info.serverName ? varz.data.serverName : null;
  const connz = useQuery({
    queryKey: ["monitor", "connz-detail", url, connId],
    queryFn: () => ipc.monitor.connz({ connectionId: connId, baseUrl: url, details: true }),
    enabled: inFront && !readBlocked && varz.data !== undefined && otherServer === null,
    refetchInterval: REFRESH_MS,
  });

  if (readBlocked) return { kind: "blocked", why: readBlocked };
  if (otherServer !== null) return { kind: "other", url, serverName: otherServer };
  if (varz.isError || connz.isError) return { kind: "unreachable", url };
  if (!connz.data) return { kind: "checking" };
  return {
    kind: "ok",
    ...findReceivers(subject, connz.data.connections, info?.clientId),
    listed: connz.data.connections.length,
    total: connz.data.total,
  };
}

function Results({ summary, connId, subject }: { summary: ConnectionSummary; connId: string; subject: string }): JSX.Element {
  const jetstream = summary.serverInfo?.jetstream === true;
  const subscribers = useSubscribers(summary, connId, subject);
  const streams = useQuery({
    queryKey: ["streams", connId],
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    enabled: jetstream,
  });
  const storing = findStreams(subject, streams.data?.streams ?? []);
  const storageKnown = !jetstream || streams.data !== undefined;

  return (
    <div className="space-y-5">
      <Verdict subject={subject} subscribers={subscribers} storing={storing} storageKnown={storageKnown} />

      <section className="space-y-2">
        <SectionLabel>Connected subscribers</SectionLabel>
        <SubscriberList state={subscribers} profileId={summary.profileId} />
      </section>

      <section className="space-y-2">
        <SectionLabel>Streams that store it</SectionLabel>
        {!jetstream ? (
          <p className="text-xs text-muted">No JetStream on this server, so nothing is stored.</p>
        ) : streams.isError ? (
          <p className="text-xs text-danger">{errorMessage(streams.error)}</p>
        ) : !streams.data ? (
          <p className="text-xs text-muted">Checking streams…</p>
        ) : storing.length === 0 ? (
          <p className="text-xs text-muted">No stream captures this subject, so a message isn't kept.</p>
        ) : (
          storing.map((s) => <StreamCard key={s.name} connId={connId} subject={subject} stream={s} />)
        )}
      </section>
    </div>
  );
}

function Verdict(props: {
  subject: string;
  subscribers: Subscribers;
  storing: StoringStream[];
  storageKnown: boolean;
}): JSX.Element {
  const { subscribers, storing, storageKnown } = props;
  const known = subscribers.kind === "ok";
  const elsewhere = subscribers.kind === "ok" ? subscribers.elsewhere.length : 0;
  const unheard = known && storageKnown && storing.length === 0 && subscribers.here.length === 0;
  const nobody = unheard && elsewhere === 0;
  const stored = !storageKnown
    ? "Checking streams"
    : storing.length === 0
      ? "Not stored"
      : `Stored by ${storing.map((s) => s.name).join(", ")}${storing.some((s) => !s.all) ? " (not all of it)" : ""}`;
  const delivered = known
    ? describeReceivers(subscribers.here, elsewhere)
    : subscribers.kind === "checking"
      ? "Checking subscribers"
      : "Subscribers unknown";

  return (
    <div
      role="status"
      className={cx("rounded-lg border px-4 py-3", unheard ? "border-warning/30 bg-warning/10" : "border-accent/25 bg-accent/10")}
    >
      <p className="font-mono text-sm font-semibold text-content">
        <Subject value={props.subject} />
      </p>
      <p className="mt-1 text-xs text-content">
        {nobody
          ? "Nothing would receive a message on this right now: no subscriber and no stream."
          : `${stored}. ${delivered}.${elsewhere > 0 ? ` ${describeElsewhere(elsewhere)}.` : ""}`}
      </p>
    </div>
  );
}

function SubscriberList({ state, profileId }: { state: Subscribers; profileId: string }): JSX.Element {
  const editProfile = useUiStore((s) => s.editProfile);
  const setUrl = (
    <Button size="sm" variant="outline" icon="link" onClick={() => editProfile({ id: profileId, field: "monitorUrl" })}>
      Set monitoring URL
    </Button>
  );

  if (state.kind === "blocked") return <p className="text-xs text-muted">Hidden: {state.why}</p>;
  if (state.kind === "checking") return <p className="text-xs text-muted">Checking subscribers…</p>;
  if (state.kind === "unreachable" || state.kind === "other") {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted">
          {state.kind === "unreachable"
            ? `Subscribers are listed by the server's monitoring endpoint, and ${state.url} didn't answer.`
            : `${state.url} answers for a different server (${state.serverName}), so its clients aren't shown.`}
        </p>
        {setUrl}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {state.here.length === 0 ? (
        <p className="text-xs text-muted">
          {state.elsewhere.length > 0 ? "No client in this account" : "No connected client"} is subscribed to it.
        </p>
      ) : (
        <ReceiverTable receivers={state.here} />
      )}
      {state.elsewhere.length > 0 && (
        <>
          <p className="pt-1 text-xs text-muted">In other accounts. They get it only if the subject is shared with their account:</p>
          <ReceiverTable receivers={state.elsewhere} />
        </>
      )}
      {state.total > state.listed && (
        <p className="text-xs text-warning">
          Only {state.listed.toLocaleString()} of {state.total.toLocaleString()} connections were checked.
        </p>
      )}
      <p className="text-2xs text-faint">
        From this server's monitoring endpoint: clients on other cluster members or leaf nodes aren't listed, and subject
        mappings aren't followed.
      </p>
    </div>
  );
}

function ReceiverTable({ receivers }: { receivers: Receiver[] }): JSX.Element {
  return (
    <Panel className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead className="text-2xs text-muted">
          <tr className="border-b border-border">
            <th className="px-3 py-2 font-medium">Client</th>
            <th className="px-3 py-2 font-medium">Subscribed to</th>
            <th className="px-3 py-2 font-medium">Queue group</th>
          </tr>
        </thead>
        <tbody>
          {receivers.map((r) => (
            <tr key={`${r.cid} ${r.subscription} ${r.queue ?? ""}`} className="border-b border-border/50 last:border-0">
              <td className="px-3 py-2">
                <span className="text-content">{r.client}</span>
                {r.isApp && (
                  <span className="ml-1.5">
                    <Badge tone="accent">this app</Badge>
                  </span>
                )}
                <span className="block text-2xs text-faint">
                  cid {r.cid}
                  {r.account && `, account ${r.account}`}
                  {r.user && `, user ${r.user}`}
                </span>
              </td>
              <td className="px-3 py-2 font-mono text-content">
                {r.subscription}
                {!r.all && <span className="ml-1.5 font-sans text-2xs text-warning">gets some of it</span>}
              </td>
              <td className="px-3 py-2 font-mono text-muted">{r.queue ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Panel>
  );
}

function StreamCard({ connId, subject, stream }: { connId: string; subject: string; stream: StoringStream }): JSX.Element {
  const openJetStream = useUiStore((s) => s.openJetStream);
  const [stored, consumers] = useQueries({
    queries: [
      {
        queryKey: ["streamSubjects", connId, stream.name, subject],
        queryFn: () => ipc.jetstream.streamSubjects({ connectionId: connId, stream: stream.name, filter: subject }),
      },
      {
        queryKey: ["consumers", connId, stream.name],
        queryFn: () => ipc.jetstream.listConsumers({ connectionId: connId, streamName: stream.name }),
      },
    ],
  });
  const count = stored.data?.subjects.reduce((sum, s) => sum + s.messages, 0);
  const receiving = (consumers.data?.consumers ?? []).filter((c) => consumerReceives(subject, c));

  return (
    <Panel className="space-y-2 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="font-mono text-sm font-semibold text-accent hover:underline"
          onClick={() => openJetStream({ view: "streams", stream: stream.name })}
        >
          {stream.name}
        </button>
        {!stream.all && <Badge tone="warning">stores some of it</Badge>}
        <span className="text-2xs text-muted">
          captures <Subjects values={stream.matched} />
          {count !== undefined && `; ${stored.data?.truncated ? "at least " : ""}${count.toLocaleString()} stored now`}
        </span>
      </div>
      {consumers.isError ? (
        <p className="text-xs text-danger">{errorMessage(consumers.error)}</p>
      ) : !consumers.data ? (
        <p className="text-xs text-muted">Checking consumers…</p>
      ) : receiving.length === 0 ? (
        <p className="text-xs text-muted">No consumer of this stream would deliver it.</p>
      ) : (
        <ul className="space-y-1">
          {receiving.map((c) => (
            <ConsumerLine key={c.name} consumer={c} onOpen={() => openJetStream({ view: "consumers", stream: stream.name, consumer: c.name })} />
          ))}
        </ul>
      )}
    </Panel>
  );
}

function ConsumerLine({ consumer, onOpen }: { consumer: ConsumerInfoDto; onOpen: () => void }): JSX.Element {
  return (
    <li className="flex flex-wrap items-center gap-2 text-xs">
      <button type="button" className="font-mono text-content hover:text-accent hover:underline" onClick={onOpen}>
        {consumer.name}
      </button>
      <Badge tone="neutral">{consumer.isPull ? "pull" : "push"}</Badge>
      {consumer.paused && <Badge tone="warning">paused</Badge>}
      <span className="text-2xs text-muted">{consumerFilters(consumer).join(", ") || "all subjects"}</span>
    </li>
  );
}
