import { useMemo, useState, type JSX } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ipc } from "@bindings";
import { suggestSubjects, type SubjectSuggestion, type SuggestionSource } from "../lib/subjectSuggest";
import { forget, useRecent } from "../lib/recents";
import { subjectsOverlap } from "../lib/subjectMatch";
import { Combo, type ComboItem } from "./Combo";
import { cx } from "./ui";

/** Streams whose subjects are looked up for suggestions; more are skipped. */
const MAX_STREAMS = 40;

/**
 * Everything worth suggesting on this connection: subjects that hold messages
 * in each stream (with counts), stream subject filters, push consumers'
 * deliver subjects, plus the caller's recent subjects. Only fetched while
 * `active` (the input is focused), then cached for 30s.
 */
export function useSubjectPool(connId: string, active: boolean, recent: string[]): SubjectSuggestion[] {
  const streams = useQuery({
    queryKey: ["streams", connId],
    queryFn: () => ipc.jetstream.listStreams({ connectionId: connId }),
    enabled: active,
    staleTime: 30_000,
  });
  const list = (streams.data?.streams ?? []).slice(0, MAX_STREAMS);
  const subjects = useQueries({
    queries: list.map((s) => ({
      queryKey: ["streamSubjects", connId, s.config.name],
      queryFn: () => ipc.jetstream.streamSubjects({ connectionId: connId, stream: s.config.name }),
      enabled: active,
      staleTime: 30_000,
    })),
  });
  const consumers = useQueries({
    queries: list.map((s) => ({
      queryKey: ["consumers", connId, s.config.name],
      queryFn: () => ipc.jetstream.listConsumers({ connectionId: connId, streamName: s.config.name }),
      enabled: active,
      staleTime: 30_000,
    })),
  });

  const pool: SubjectSuggestion[] = recent.map((subject, age) => ({ subject, source: "recent", age }));
  list.forEach((s, i) => {
    for (const subj of s.config.subjects) pool.push({ subject: subj, source: "stream", detail: s.config.name });
    for (const c of subjects[i]?.data?.subjects ?? []) {
      pool.push({ subject: c.subject, source: "stored", count: c.messages, detail: s.config.name });
    }
    for (const c of consumers[i]?.data?.consumers ?? []) {
      if (c.deliverSubject) pool.push({ subject: c.deliverSubject, source: "consumer", detail: `push consumer ${c.name}` });
    }
  });
  return pool;
}

const hasWildcard = (subject: string): boolean => subject.split(".").some((t) => t === "*" || t === ">");

/** `orders.eu.>` → `orders.eu.`: the branch as a prefix to keep typing after. */
const branchPrefix = (subject: string): string => subject.replace(/>$/, "");

const SOURCE_LABEL: Record<SuggestionSource, string> = {
  recent: "recent",
  stored: "stored",
  stream: "stream",
  consumer: "consumer",
  wildcard: "branch",
};

/**
 * A subject text input suggesting the ones used lately and the ones the server
 * holds. Whoever uses the subject records it with `rememberSubject`.
 */
export function SubjectInput(props: {
  connId: string;
  value: string;
  onChange: (subject: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  "aria-label"?: string;
  /**
   * Suggest only subjects that can be published to: wildcard subjects are
   * left out, and picking a branch fills in its prefix (`orders.eu.`) to
   * keep drilling down instead of a wildcard.
   */
  literal?: boolean;
  /** Suggest only subjects that fall within one of these patterns. */
  within?: string[];
}): JSX.Element {
  const [focused, setFocused] = useState(false);
  const recent = useRecent("subject");
  const pool = useSubjectPool(props.connId, focused, recent);
  const literal = props.literal === true;
  const { value, within } = props;
  const items: ComboItem[] = useMemo(() => {
    const usable = within?.length ? pool.filter((s) => within.some((w) => subjectsOverlap(w, s.subject))) : pool;
    const all = suggestSubjects(value, usable);
    return (literal ? all.filter((s) => s.source === "wildcard" || !hasWildcard(s.subject)) : all).map((s) => ({
      // A drill-down branch invites going one level deeper.
      value: literal && s.source === "wildcard" ? branchPrefix(s.subject) : s.subject,
      keepOpen: s.source === "wildcard",
      note: s.count === undefined ? undefined : `${s.count.toLocaleString()} msg${s.count === 1 ? "" : "s"}`,
      noteTitle: "Messages stored on this subject",
      badge: SOURCE_LABEL[s.source],
      badgeTitle: s.detail,
      onForget: s.source === "recent" ? () => forget("subject", s.subject) : undefined,
    }));
  }, [value, pool, literal, within]);

  return (
    <Combo
      value={value}
      onChange={props.onChange}
      items={items}
      onFocus={() => setFocused(true)}
      aria-label={props["aria-label"] ?? "Subject"}
      placeholder={props.placeholder}
      disabled={props.disabled}
      className={cx("w-full", props.className)}
      inputClassName="font-mono"
    />
  );
}
