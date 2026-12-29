import { useCallback, useEffect, useRef, useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ipc } from "@bindings";
import type { KvEntryDto, ListBucketsResponse } from "@bindings";
import { emptyPick, useListChoice } from "../../lib/useListChoice";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useAccess } from "../../lib/access";
import { ListFilter, matching } from "../../components/ListFilter";
import { LongList } from "../../components/LongList";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Badge, Button, EmptyState, Panel, SectionLabel, cx } from "../../components/ui";
import { plural } from "../../lib/words";
import { Select } from "../../components/Select";
import { useConfirm } from "../../components/ConfirmDialog";
import { errorMessage } from "../messaging/message";
import { KvKeyHistory } from "./KvKeyHistory";
import { KvWatchFeed } from "./KvWatchFeed";
import { base64ToUtf8, entryKey, historyKey, keysKey, utf8ToBase64 } from "./kvShared";
import { parseCount } from "./jsFormat";
import { bucketNameError, parseTtlSeconds, TTL_ERROR } from "./bucketFields";

const bucketsKey = (connId: string): [string, string] => ["kvBuckets", connId];
// NATS's own rules for keys, checked as they are typed: the client library's
// refusal of a bad one blames a leading dot whatever was actually wrong.
const KEY_CHARS = /^[-/_=.A-Za-z0-9]+$/;
const validKey = (k: string): boolean => KEY_CHARS.test(k) && !k.startsWith(".") && !k.endsWith(".");
/** The most revisions of a key a bucket can keep. */
const MAX_HISTORY = 64;

export function KvView(): JSX.Element {
  return <RequireConnection>{(connId) => <Kv connId={connId} />}</RequireConnection>;
}

function Kv({ connId }: { connId: string }): JSX.Element {
  const inFront = useInFront();
  const buckets = useQuery({
    queryKey: bucketsKey(connId),
    queryFn: () => ipc.jetstream.listBuckets({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
    enabled: inFront,
  });
  const bucketNames = (buckets.data?.buckets ?? []).map((b) => b.bucket);

  const bucketChoice = useListChoice(
    bucketNames,
    buckets.dataUpdatedAt,
    () => {
      setSelectedKey(null);
      setWatching(false);
    },
    "kvBucket",
  );
  const bucket = bucketChoice.chosen;
  const pickBucket = bucketChoice.pick;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [watching, setWatching] = useState(false);
  const { readBlocked, writeBlocked } = useAccess(connId);
  const qc = useQueryClient();
  const confirm = useConfirm();

  const keys = useQuery({
    queryKey: keysKey(connId, bucket ?? ""),
    queryFn: () => ipc.jetstream.listKeys({ connectionId: connId, bucket: bucket ?? "" }),
    enabled: inFront && bucket !== null,
    refetchInterval: LIST_REFETCH_MS,
  });
  const keyList = keys.data?.keys ?? [];
  // The filter belongs to the bucket it was typed for.
  const [filtered, setFiltered] = useState<[bucket: string | null, text: string]>([null, ""]);
  const filter = filtered[0] === bucket ? filtered[1] : "";
  const shownKeys = matching(keyList, filter, (k) => k);
  const isRefreshing = buckets.isFetching || keys.isFetching;
  const refetchAll = (): void => {
    void buckets.refetch();
    if (bucket !== null) void keys.refetch();
  };
  const history = buckets.data?.buckets.find((b) => b.bucket === bucket)?.history;

  const removeBucket = useMutation({
    mutationFn: (name: string) => ipc.jetstream.kvDeleteBucket({ connectionId: connId, bucket: name }),
    onSuccess: (_d, name) => {
      pickBucket(null);
      // Drop it now: until the list is refetched it would be picked again.
      qc.setQueryData<ListBucketsResponse>(bucketsKey(connId), (old) =>
        old ? { buckets: old.buckets.filter((b) => b.bucket !== name) } : old,
      );
      setSelectedKey(null);
      void qc.invalidateQueries({ queryKey: bucketsKey(connId) });
    },
  });
  const askDeleteBucket = (name: string): void => {
    void confirm({
      title: `Delete bucket "${name}"?`,
      typeName: name,
      description: "The whole bucket, not just one key. This cannot be undone.",
      consequences: [
        keys.data ? `${plural(keyList.length, "key")} and all their history are removed.` : "All its keys and their history are removed.",
        "Anything that reads, writes or watches this bucket starts failing.",
      ],
      confirmLabel: "Delete bucket",
      confirmIcon: "trash",
    }).then((ok) => {
      if (!ok) return;
      setWatching(false);
      removeBucket.mutate(name);
    });
  };

  return (
    <SplitPane id="kv" className="h-full gap-4 p-4" initial={72} min={40} max={85} stackBelow={1024}>
      {/* Stacked in a narrow window: keep it usable, and let the page scroll. */}
      <div className="flex h-full min-h-[24rem] shrink-0 flex-col gap-3 overflow-hidden lg:min-h-0">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            className="w-[12em]"
            recentKind="kvBucket"
            value={bucket ?? ""}
            onChange={(v) => {
              pickBucket(v);
              setSelectedKey(null);
            }}
            options={bucketNames.map((n) => ({ value: n, label: n }))}
            disabled={bucketNames.length === 0}
            placeholder={emptyPick(buckets, "No buckets")}
          />
          {bucket && keys.data && <span className="text-xs text-muted">{plural(keyList.length, "key")}</span>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              icon="replay"
              iconClassName={isRefreshing ? "animate-spin" : undefined}
              onClick={refetchAll}
              disabled={isRefreshing}
            >
              Refresh
            </Button>
            <Button
              size="sm"
              variant={watching ? "primary" : "outline"}
              icon="activity"
              aria-pressed={watching}
              onClick={() => setWatching((w) => !w)}
              disabled={bucket === null || !!readBlocked}
              title={readBlocked ?? "Show changes to this bucket as they happen"}
            >
              {watching ? "Stop watching" : "Watch"}
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              onClick={() => bucket !== null && askDeleteBucket(bucket)}
              disabled={bucket === null || !!writeBlocked || removeBucket.isPending}
              title={writeBlocked}
            >
              Delete bucket
            </Button>
          </div>
        </div>
        {removeBucket.isError && <p className="text-xs text-danger">{errorMessage(removeBucket.error)}</p>}
        {bucketChoice.gone !== null && (
          <p role="status" className="text-xs text-warning">
            Bucket “{bucketChoice.gone}” no longer exists.
          </p>
        )}

        {buckets.isError ? (
          <p className="text-xs text-danger">{errorMessage(buckets.error)}</p>
        ) : buckets.data && bucket === null ? (
          <EmptyState flush title="No KV buckets">
            Create one with the form on the right.
          </EmptyState>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-[210px_1fr]">
            <Panel className="flex min-h-0 flex-col overflow-hidden p-2">
              {keys.isError && <p className="p-2 text-xs text-danger">{errorMessage(keys.error)}</p>}
              {/* Only say there are none once the list has come back. */}
              {!keys.data ? (
                !keys.isError && <p className="p-3 text-xs text-muted">Loading keys…</p>
              ) : keyList.length === 0 ? (
                <p className="p-3 text-xs text-muted">No keys in this bucket.</p>
              ) : (
                <>
                  <ListFilter
                    label="Filter keys"
                    value={filter}
                    onChange={(text) => setFiltered([bucket, text])}
                    shown={shownKeys.length}
                    total={keyList.length}
                  />
                  <LongList
                    label="Keys"
                    items={shownKeys}
                    rowHeight={30}
                    keyOf={(k) => k}
                    className="max-h-[90vh] min-h-0 flex-1 overflow-auto"
                  >
                    {(k) => (
                      <button
                        type="button"
                        onClick={() => setSelectedKey(k)}
                        title={k}
                        className={cx(
                          "h-7 w-full truncate rounded-lg px-2.5 text-left font-mono text-xs",
                          k === selectedKey ? "bg-accent/10 text-accent" : "text-content hover:bg-surface-2",
                        )}
                      >
                        {k}
                      </button>
                    )}
                  </LongList>
                </>
              )}
            </Panel>

            <div className="min-h-0 overflow-auto">
              {bucket && selectedKey ? (
                <KeyDetail
                  // A fresh editor per key: an unsaved draft belongs to one key.
                  key={`${bucket}/${selectedKey}`}
                  connId={connId}
                  bucket={bucket}
                  keyName={selectedKey}
                  history={history}
                  onDeleted={() => setSelectedKey(null)}
                />
              ) : (
                <EmptyState title="Select a key">
                  Pick a key on the left to view and edit its value, or add one on the right.
                </EmptyState>
              )}
            </div>
          </div>
        )}
        {watching && bucket !== null && !readBlocked && (
          <KvWatchFeed key={`${connId}/${bucket}`} connId={connId} bucket={bucket} onSelect={setSelectedKey} />
        )}
      </div>

      <div className="shrink-0 space-y-4 overflow-auto">
        <CreateKvBucketForm
          connId={connId}
          onCreated={(b) => {
            pickBucket(b);
            setSelectedKey(null);
          }}
        />
        {bucket && <NewKeyForm connId={connId} bucket={bucket} onCreated={setSelectedKey} />}
      </div>
    </SplitPane>
  );
}

function CreateKvBucketForm({
  connId,
  onCreated,
}: {
  connId: string;
  onCreated: (bucket: string) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const { writeBlocked } = useAccess(connId);
  const [bucket, setBucket] = useState("");
  const [history, setHistory] = useState("1");
  const [ttl, setTtl] = useState("");
  const [storage, setStorage] = useState("file");

  const name = bucket.trim();
  const nHistory = parseCount(history);
  const ttlSeconds = parseTtlSeconds(ttl);
  const nameError = bucketNameError(name);
  const historyError =
    nHistory === null || (nHistory ?? 1) > MAX_HISTORY ? `A whole number from 1 to ${MAX_HISTORY}.` : null;
  const ttlError = ttlSeconds === null ? TTL_ERROR : null;

  const create = useMutation({
    mutationFn: () =>
      ipc.jetstream.kvCreateBucket({
        connectionId: connId,
        bucket: name,
        history: nHistory ?? 1,
        ttlSeconds: ttlSeconds ?? undefined,
        storage,
      }),
    onSuccess: () => {
      const created = name;
      setBucket("");
      setHistory("1");
      setTtl("");
      void qc.invalidateQueries({ queryKey: bucketsKey(connId) });
      onCreated(created);
    },
  });

  const canSubmit = name !== "" && !nameError && !historyError && !ttlError && !create.isPending;

  return (
    <Panel className="h-fit space-y-3 p-4">
      <SectionLabel>Create bucket</SectionLabel>
      <label className="block space-y-1.5">
        <span className="text-2xs text-muted">Bucket name</span>
        <input
          className="field font-mono"
          value={bucket}
          onChange={(e) => setBucket(e.target.value)}
          placeholder="config"
        />
        {nameError && <span className="block text-2xs text-danger">{nameError}</span>}
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block space-y-1.5">
          <span className="text-2xs text-muted">History</span>
          <input
            className="field tabular-nums"
            value={history}
            onChange={(e) => setHistory(e.target.value)}
            placeholder="1"
            inputMode="numeric"
          />
          {historyError && <span className="block text-2xs text-danger">{historyError}</span>}
        </label>
        <label className="block space-y-1.5">
          <span className="text-2xs text-muted">TTL</span>
          <input
            className="field tabular-nums"
            value={ttl}
            onChange={(e) => setTtl(e.target.value)}
            placeholder="∞ or 1h"
          />
          {ttlError && <span className="block text-2xs text-danger">{ttlError}</span>}
        </label>
      </div>
      <label className="block space-y-1.5">
        <span className="text-2xs text-muted">Storage</span>
        <Select
          value={storage}
          onChange={setStorage}
          options={[
            { value: "file", label: "File" },
            { value: "memory", label: "Memory" },
          ]}
        />
      </label>
      <Button
        icon="plus"
        className="w-full"
        onClick={() => create.mutate()}
        disabled={!canSubmit || !!writeBlocked}
        title={writeBlocked}
      >
        {create.isPending ? "Creating…" : "Create bucket"}
      </Button>
      {create.isError && <p className="text-xs text-danger">{errorMessage(create.error)}</p>}
    </Panel>
  );
}

function KeyDetail({
  connId,
  bucket,
  keyName,
  history,
  onDeleted,
}: {
  connId: string;
  bucket: string;
  keyName: string;
  /** Revisions the bucket keeps per key. */
  history?: number;
  onDeleted: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { readBlocked, writeBlocked } = useAccess(connId);
  const entry = useQuery({
    enabled: !readBlocked,
    queryKey: entryKey(connId, bucket, keyName),
    queryFn: () => ipc.jetstream.kvGet({ connectionId: connId, bucket, key: keyName }),
  });

  const dto: KvEntryDto | null = (!readBlocked && entry.data?.entry) || null;

  const [draft, setDraft] = useState("");
  // True when the stored value isn't UTF-8: we then edit/save base64 verbatim.
  const [binary, setBinary] = useState(false);

  const [showHistory, setShowHistory] = useState(false);
  // The stored revision the editor was last filled from, and the live draft.
  const loaded = useRef<{ revision: number; text: string } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** A newer revision that arrived while there were unsaved edits. */
  const [newer, setNewer] = useState<number | null>(null);

  const load = useCallback((next: KvEntryDto | null): void => {
    const text = next ? base64ToUtf8(next.valueBase64) : "";
    const value = text ?? next?.valueBase64 ?? "";
    loaded.current = next ? { revision: next.revision, text: value } : null;
    setNewer(null);
    setBinary(text === null);
    setDraft(value);
  }, []);

  // Fill the editor when a fresh entry arrives, unless that would throw away
  // what's being typed (a watch or another client can change the key any time).
  useEffect(() => {
    const was = loaded.current;
    const value = dto ? (base64ToUtf8(dto.valueBase64) ?? dto.valueBase64) : "";
    const edited = was !== null && draftRef.current !== was.text && draftRef.current !== value;
    if (dto && edited) {
      if (dto.revision !== was.revision) setNewer(dto.revision);
      return;
    }
    load(dto);
  }, [dto, load]);

  const invalidate = (): void => {
    void qc.invalidateQueries({ queryKey: entryKey(connId, bucket, keyName) });
    void qc.invalidateQueries({ queryKey: historyKey(connId, bucket, keyName) });
  };

  const save = useMutation({
    mutationFn: () =>
      ipc.jetstream.kvPut({
        connectionId: connId,
        bucket,
        key: keyName,
        valueBase64: binary ? draft.trim() : utf8ToBase64(draft),
      }),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: () => ipc.jetstream.kvDelete({ connectionId: connId, bucket, key: keyName }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keysKey(connId, bucket) });
      onDeleted();
    },
  });

  return (
    <Panel className="space-y-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-sm text-content">{keyName}</span>
          {dto && <Badge tone="neutral">rev {dto.revision}</Badge>}
          {dto?.isDeleted && <Badge tone="danger">deleted</Badge>}
          {binary && <Badge tone="warning">binary (base64)</Badge>}
        </div>
        <Button
          size="sm"
          variant="danger"
          icon="trash"
          className="shrink-0"
          disabled={!!writeBlocked}
          title={writeBlocked}
          onClick={() => {
            void confirm({
              title: `Delete key "${keyName}"?`,
              typeName: keyName,
              description: `In bucket "${bucket}".`,
              consequences: [
                "Writes a delete marker: reads for this key return not-found from then on.",
                "Older revisions stay until the bucket's history limit rolls them off.",
              ],
              confirmLabel: "Delete key",
              confirmIcon: "trash",
            }).then((ok) => {
              if (ok) remove.mutate();
            });
          }}
        >
          Delete
        </Button>
      </div>

      {entry.isError && <p className="text-xs text-danger">{errorMessage(entry.error)}</p>}
      {newer !== null && (
        <p role="status" className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-2xs text-content">
          <span className="font-medium">This key changed (now rev {newer}).</span> Your edit is kept: Save overwrites the newer
          value, Reload discards your edit.
        </p>
      )}

      <textarea
        className="field-mono min-h-[160px]"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        spellCheck={false}
        placeholder={readBlocked ? "Value hidden: this connection is write-only. Use “Put key” to write one." : "(empty)"}
        readOnly={!!writeBlocked || !!readBlocked}
      />
      <p className="text-2xs text-muted">
        {binary
          ? "The value isn't valid UTF-8, so you're editing its base64."
          : "Plain-text (UTF-8) value. Stored as base64 on the wire."}
      </p>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          icon="check"
          onClick={() => save.mutate()}
          disabled={save.isPending || !!writeBlocked || !!readBlocked}
          title={writeBlocked ?? readBlocked}
        >
          {save.isPending ? "Saving…" : "Save"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon="replay"
          iconClassName={entry.isFetching ? "animate-spin" : undefined}
          onClick={() => void entry.refetch().then((r) => load(r.data?.entry ?? null))}
          disabled={entry.isFetching || !!readBlocked}
          title={readBlocked}
        >
          {entry.isFetching ? "Reloading…" : "Reload"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon="clock"
          className="ml-auto"
          aria-expanded={showHistory}
          onClick={() => setShowHistory((h) => !h)}
          disabled={!!readBlocked}
          title={readBlocked}
        >
          {showHistory ? "Hide history" : "History"}
        </Button>
      </div>
      {save.isError && <p className="text-xs text-danger">{errorMessage(save.error)}</p>}
      {remove.isError && <p className="text-xs text-danger">{errorMessage(remove.error)}</p>}
      {showHistory && !readBlocked && (
        <KvKeyHistory
          connId={connId}
          bucket={bucket}
          keyName={keyName}
          keeps={history}
          onRestored={() => {
            // Show the restored value, replacing any unsaved edit.
            loaded.current = null;
            invalidate();
          }}
        />
      )}
    </Panel>
  );
}

function NewKeyForm({
  connId,
  bucket,
  onCreated,
}: {
  connId: string;
  bucket: string;
  onCreated: (key: string) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const { writeBlocked } = useAccess(connId);

  const create = useMutation({
    mutationFn: () =>
      ipc.jetstream.kvPut({
        connectionId: connId,
        bucket,
        key: key.trim(),
        valueBase64: utf8ToBase64(value),
      }),
    onSuccess: () => {
      const created = key.trim();
      setKey("");
      setValue("");
      void qc.invalidateQueries({ queryKey: keysKey(connId, bucket) });
      onCreated(created);
    },
  });

  const keyError =
    key.trim() !== "" && !validKey(key.trim())
      ? "Letters, digits and - _ = / . only, with no dot at either end."
      : null;
  const canSubmit = key.trim() !== "" && !keyError && !create.isPending;

  return (
    <Panel className="h-fit space-y-3 p-4">
      <SectionLabel>New key</SectionLabel>
      <label className="block space-y-1.5">
        <span className="text-2xs text-muted">Key</span>
        <input
          className="field font-mono"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="config.timeout"
        />
        {keyError && <span className="block text-2xs text-danger">{keyError}</span>}
      </label>
      <label className="block space-y-1.5">
        <span className="text-2xs text-muted">Value (UTF-8)</span>
        <textarea
          className="field-mono min-h-[80px]"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
        />
      </label>
      <Button
        icon="plus"
        className="w-full"
        onClick={() => create.mutate()}
        disabled={!canSubmit || !!writeBlocked}
        title={writeBlocked}
      >
        {create.isPending ? "Saving…" : "Put key"}
      </Button>
      {create.isError && <p className="text-xs text-danger">{errorMessage(create.error)}</p>}
    </Panel>
  );
}
