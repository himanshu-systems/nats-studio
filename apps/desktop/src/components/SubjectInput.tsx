import { useId, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { ipc } from "@bindings";
import { suggestSubjects, type SubjectSuggestion, type SuggestionSource } from "../lib/subjectSuggest";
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

  const pool: SubjectSuggestion[] = recent.map((subject) => ({ subject, source: "recent" }));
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
 * A subject text input with a suggestion list (combobox). Arrow keys move,
 * Enter/Tab pick the highlighted suggestion, Escape closes. With nothing
 * highlighted Enter submits the surrounding form as usual.
 */
export function SubjectInput(props: {
  connId: string;
  value: string;
  onChange: (subject: string) => void;
  recent: string[];
  placeholder?: string;
  className?: string;
  "aria-label"?: string;
  /**
   * Suggest only subjects that can be published to: wildcard subjects are
   * left out, and picking a branch fills in its prefix (`orders.eu.`) to
   * keep drilling down instead of a wildcard.
   */
  literal?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const pool = useSubjectPool(props.connId, focused, props.recent);
  const literal = props.literal === true;
  const items = useMemo(() => {
    const all = suggestSubjects(props.value, pool);
    return literal ? all.filter((s) => s.source === "wildcard" || !hasWildcard(s.subject)) : all;
  }, [props.value, pool, literal]);
  const show = open && items.length > 0;

  const pick = (s: SubjectSuggestion): void => {
    props.onChange(literal && s.source === "wildcard" ? branchPrefix(s.subject) : s.subject);
    // A drill-down branch invites going one level deeper: keep the list open.
    setOpen(s.source === "wildcard");
    setActive(-1);
  };

  return (
    <div className={cx("relative w-full", props.className)}>
      <input
        className="field font-mono"
        role="combobox"
        aria-label={props["aria-label"] ?? "Subject"}
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={show && active >= 0 ? `${listId}-${active}` : undefined}
        value={props.value}
        placeholder={props.placeholder}
        spellCheck={false}
        autoComplete="off"
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          props.onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && items.length > 0) {
            e.preventDefault();
            setOpen(true);
            setActive((a) => (a + 1) % items.length);
          } else if (e.key === "ArrowUp" && items.length > 0) {
            e.preventDefault();
            setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
          } else if ((e.key === "Enter" || e.key === "Tab") && show && active >= 0) {
            e.preventDefault();
            pick(items[active]!);
          } else if (e.key === "Escape" && show) {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      {show && (
        <ul
          id={listId}
          role="listbox"
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-72 overflow-auto rounded-lg border border-border bg-surface py-1 shadow-lg"
        >
          {items.map((s, i) => (
            <li
              key={s.subject}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
              onMouseEnter={() => setActive(i)}
              className={cx(
                "flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs",
                i === active ? "bg-accent/10" : "hover:bg-surface-2",
              )}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-content">
                {literal && s.source === "wildcard" ? branchPrefix(s.subject) : s.subject}
              </span>
              {s.count !== undefined && (
                <span className="shrink-0 tabular-nums text-faint" title="Messages stored on this subject">
                  {s.count.toLocaleString()} msg{s.count === 1 ? "" : "s"}
                </span>
              )}
              <span
                className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted"
                title={s.detail}
              >
                {SOURCE_LABEL[s.source]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
