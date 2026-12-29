import { useRef, useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ipc } from "@bindings";
import type { ListObjectBucketsResponse, ObjectInfoDto, ObjectProgress } from "@bindings";
import { emptyPick, useListChoice } from "../../lib/useListChoice";
import { useInFront } from "../../lib/inFront";
import { LIST_REFETCH_MS } from "../../lib/liveEvents";
import { useAccess } from "../../lib/access";
import { useTimeFormat } from "../../lib/time";
import { ListFilter, matching } from "../../components/ListFilter";
import { LongList } from "../../components/LongList";
import { RequireConnection } from "../../components/RequireConnection";
import { SplitPane } from "../../components/SplitPane";
import { Badge, Button, EmptyState, Panel, SectionLabel, cx } from "../../components/ui";
import { plural } from "../../lib/words";
import { Select } from "../../components/Select";
import { useProduction } from "../../lib/production";
import { useConfirm } from "../../components/ConfirmDialog";
import { errorMessage } from "../messaging/message";
import { bucketNameError, parseTtlSeconds, TTL_ERROR } from "./bucketFields";

const bucketsKey = (connId: string): [string, string] => ["objBuckets", connId];
const objectsKey = (connId: string, bucket: string): [string, string, string] => [
  "objObjects",
  connId,
  bucket,
];

/** Human-readable byte size. */
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

/**
 * Encode bytes to base64 in 0x8000-byte chunks — a single
 * `String.fromCharCode(...bytes)` blows the argument-count stack for large files.
 */
function chunkedBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Trailing path segment of a native file path (handles `\` and `/`). */
function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Streaming transfer progress bar (bytes / total). */
function ProgressBar({ p, label }: { p: ObjectProgress | null; label: string }): JSX.Element {
  const pct = p && p.total > 0 ? Math.min(100, (p.bytes / p.total) * 100) : p?.done ? 100 : 0;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-2xs text-muted">
        <span>{label}</span>
        <span className="tabular-nums">
          {p ? `${formatBytes(p.bytes)} / ${formatBytes(p.total)}` : "starting…"}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
        <div
          className="h-full rounded-full bg-accent transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

/** base64 -> Blob download via a synthetic anchor. */
function downloadBase64(name: string, b64: string): void {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function ObjectStoreView(): JSX.Element {
  return (
    <RequireConnection>{(connId) => <ObjectStore connId={connId} />}</RequireConnection>
  );
}

function ObjectStore({ connId }: { connId: string }): JSX.Element {
  const qc = useQueryClient();
  const { writeBlocked } = useAccess(connId);
  const inFront = useInFront();
  const buckets = useQuery({
    queryKey: bucketsKey(connId),
    queryFn: () => ipc.jetstream.listObjectBuckets({ connectionId: connId }),
    refetchInterval: LIST_REFETCH_MS,
    enabled: inFront,
  });
  const bucketNames = (buckets.data?.buckets ?? []).map((b) => b.bucket);

  const bucketChoice = useListChoice(bucketNames, buckets.dataUpdatedAt, () => setSelected(null), "objectBucket");
  const bucket = bucketChoice.chosen;
  const pickBucket = bucketChoice.pick;

  const [selected, setSelected] = useState<string | null>(null);

  const objects = useQuery({
    queryKey: objectsKey(connId, bucket ?? ""),
    queryFn: () => ipc.jetstream.listObjects({ connectionId: connId, bucket: bucket ?? "" }),
    enabled: inFront && bucket !== null,
    refetchInterval: LIST_REFETCH_MS,
  });
  const objectList = objects.data?.objects ?? [];
  const selectedObject = objectList.find((o) => o.name === selected) ?? null;
  // The filter belongs to the bucket it was typed for.
  const [filtered, setFiltered] = useState<[bucket: string | null, text: string]>([null, ""]);
  const filter = filtered[0] === bucket ? filtered[1] : "";
  const shownObjects = matching(objectList, filter, (o) => o.name);
  const isRefreshing = buckets.isFetching || objects.isFetching;
  const refetchAll = (): void => {
    void buckets.refetch();
    if (bucket !== null) void objects.refetch();
  };

  const confirm = useConfirm();
  const removeBucket = useMutation({
    mutationFn: (name: string) => ipc.jetstream.objectDeleteBucket({ connectionId: connId, bucket: name }),
    onSuccess: (_d, name) => {
      pickBucket(null);
      // Drop it now: until the list is refetched it would be picked again.
      qc.setQueryData<ListObjectBucketsResponse>(bucketsKey(connId), (old) =>
        old ? { buckets: old.buckets.filter((b) => b.bucket !== name) } : old,
      );
      setSelected(null);
      void qc.invalidateQueries({ queryKey: bucketsKey(connId) });
    },
  });
  const askDeleteBucket = (name: string): void => {
    void confirm({
      title: `Delete bucket "${name}"?`,
      typeName: name,
      description: "The whole bucket, not just one object. This cannot be undone.",
      consequences: [
        objects.data ? `${plural(objectList.length, "object")} will be removed.` : "All its objects will be removed.",
        "Anything that reads or writes this bucket starts failing.",
      ],
      confirmLabel: "Delete bucket",
      confirmIcon: "trash",
    }).then((ok) => {
      if (ok) removeBucket.mutate(name);
    });
  };

  const fileRef = useRef<HTMLInputElement>(null);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const buf = new Uint8Array(await file.arrayBuffer());
      const b64 = chunkedBase64(buf);
      return ipc.jetstream.objectPut({
        connectionId: connId,
        bucket: bucket ?? "",
        name: file.name,
        dataBase64: b64,
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: objectsKey(connId, bucket ?? "") }),
  });

  const production = useProduction();
  const mayReplace = async (name: string): Promise<boolean> => {
    if (!production || !objectList.some((o) => o.name === name)) return true;
    return confirm({
      title: `Replace object "${name}"?`,
      description: "The stored file is overwritten. This cannot be undone.",
      typeName: name,
      confirmLabel: "Replace object",
    });
  };

  // Streaming upload: pick a real file path, stream it in Rust (no base64), show
  // a live progress bar. Sits alongside the small-file `upload` mutation above.
  const [streamUp, setStreamUp] = useState<{ name: string; p: ObjectProgress | null } | null>(
    null,
  );
  const [streamUpErr, setStreamUpErr] = useState<string | null>(null);

  async function streamUpload(): Promise<void> {
    if (!bucket) return;
    const picked = await open({ multiple: false, title: "Pick a file to upload" });
    if (typeof picked !== "string") return;
    const name = basename(picked);
    if (!(await mayReplace(name))) return;
    setStreamUpErr(null);
    setStreamUp({ name, p: null });
    try {
      await ipc.jetstream.objectPutFile(
        { connectionId: connId, bucket, name, path: picked },
        (p) => setStreamUp((s) => (s ? { ...s, p } : s)),
      );
      void qc.invalidateQueries({ queryKey: objectsKey(connId, bucket) });
    } catch (e) {
      setStreamUpErr(errorMessage(e));
    } finally {
      setStreamUp(null);
    }
  }

  return (
    <SplitPane id="objectstore" className="h-full gap-4 p-4" initial={72} min={40} max={85} stackBelow={1024}>
      {/* Stacked in a narrow window: keep it usable, and let the page scroll. */}
      <div className="flex h-full min-h-[24rem] shrink-0 flex-col gap-3 overflow-hidden lg:min-h-0">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            className="w-[12em]"
            recentKind="objectBucket"
            value={bucket ?? ""}
            onChange={(v) => {
              pickBucket(v);
              setSelected(null);
            }}
            options={bucketNames.map((n) => ({ value: n, label: n }))}
            disabled={bucketNames.length === 0}
            placeholder={emptyPick(buckets, "No buckets")}
          />
          {bucket && objects.data && <span className="text-xs text-muted">{plural(objectList.length, "object")}</span>}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void mayReplace(file.name).then((ok) => ok && upload.mutate(file));
                e.target.value = "";
              }}
            />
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
              // The icon spins while busy: a longer label moved the list below.
              icon={upload.isPending ? "replay" : "plus"}
              iconClassName={upload.isPending ? "animate-spin" : undefined}
              onClick={() => fileRef.current?.click()}
              disabled={bucket === null || upload.isPending || !!writeBlocked}
              title={writeBlocked ?? (upload.isPending ? "Uploading…" : undefined)}
            >
              Upload
            </Button>
            <Button
              size="sm"
              variant="outline"
              icon={streamUp ? "replay" : "send"}
              iconClassName={streamUp ? "animate-spin" : undefined}
              onClick={() => void streamUpload()}
              disabled={bucket === null || streamUp !== null || !!writeBlocked}
              title={writeBlocked}
            >
              Stream file
            </Button>
            <Button
              size="sm"
              variant="danger"
              icon="trash"
              onClick={() => bucket !== null && askDeleteBucket(bucket)}
              disabled={bucket === null || !!writeBlocked || removeBucket.isPending || streamUp !== null || upload.isPending}
              title={writeBlocked}
            >
              Delete bucket
            </Button>
          </div>
        </div>

        {buckets.isError && <p className="text-xs text-danger">{errorMessage(buckets.error)}</p>}
        {upload.isError && <p className="text-xs text-danger">{errorMessage(upload.error)}</p>}
        {removeBucket.isError && <p className="text-xs text-danger">{errorMessage(removeBucket.error)}</p>}
        {bucketChoice.gone !== null && (
          <p role="status" className="text-xs text-warning">
            Bucket “{bucketChoice.gone}” no longer exists.
          </p>
        )}
        {streamUp && <ProgressBar p={streamUp.p} label={`Uploading ${streamUp.name}`} />}
        {streamUpErr && <p className="text-xs text-danger">{streamUpErr}</p>}

        {buckets.data && bucket === null ? (
          <EmptyState flush title="No Object-Store buckets">
            Create one with the form on the right.
          </EmptyState>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-[220px_1fr]">
            <Panel className="flex min-h-0 flex-col overflow-hidden p-2">
            {objects.isError && (
              <p className="p-2 text-xs text-danger">{errorMessage(objects.error)}</p>
            )}
            {/* Only say there are none once the list has come back. */}
            {!objects.data ? (
              !objects.isError && !buckets.isError && <p className="p-3 text-xs text-muted">Loading objects…</p>
            ) : objectList.length === 0 ? (
              <p className="p-3 text-xs text-muted">No objects in this bucket.</p>
            ) : (
              <>
                <ListFilter
                  label="Filter objects"
                  value={filter}
                  onChange={(text) => setFiltered([bucket, text])}
                  shown={shownObjects.length}
                  total={objectList.length}
                />
                <LongList
                  label="Objects"
                  items={shownObjects}
                  rowHeight={48}
                  keyOf={(o) => o.name}
                  className="max-h-[90vh] min-h-0 flex-1 overflow-auto"
                >
                  {(o) => (
                    <button
                      type="button"
                      onClick={() => setSelected(o.name)}
                      title={o.name}
                      className={cx(
                        "h-[46px] w-full rounded-lg px-2.5 text-left",
                        o.name === selected
                          ? "bg-accent/10 text-accent"
                          : "text-content hover:bg-surface-2",
                      )}
                    >
                      <span className="block truncate font-mono text-xs">{o.name}</span>
                      <span className="block text-2xs leading-snug text-muted">{formatBytes(o.size)}</span>
                    </button>
                  )}
                </LongList>
              </>
            )}
          </Panel>

          <div className="min-h-0 space-y-4 overflow-auto">
            {bucket && selectedObject ? (
              <ObjectDetail
                connId={connId}
                bucket={bucket}
                object={selectedObject}
                onDeleted={() => setSelected(null)}
              />
            ) : (
              <EmptyState title="Select an object">
                Pick an object to see its info and download it, or upload a new one.
              </EmptyState>
            )}
          </div>
        </div>
      )}
      </div>

      <div className="shrink-0 space-y-4 overflow-auto">
        <CreateObjectBucketForm
          connId={connId}
          onCreated={(b) => {
            pickBucket(b);
            setSelected(null);
          }}
        />
      </div>
    </SplitPane>
  );
}

function CreateObjectBucketForm({
  connId,
  onCreated,
}: {
  connId: string;
  onCreated: (bucket: string) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const { writeBlocked } = useAccess(connId);
  const [bucket, setBucket] = useState("");
  const [ttl, setTtl] = useState("");
  const [storage, setStorage] = useState("file");

  const name = bucket.trim();
  const ttlSeconds = parseTtlSeconds(ttl);
  const nameError = bucketNameError(name);
  const ttlError = ttlSeconds === null ? TTL_ERROR : null;

  const create = useMutation({
    mutationFn: () =>
      ipc.jetstream.objectCreateBucket({
        connectionId: connId,
        bucket: name,
        ttlSeconds: ttlSeconds ?? undefined,
        storage,
      }),
    onSuccess: () => {
      const created = name;
      setBucket("");
      setTtl("");
      void qc.invalidateQueries({ queryKey: bucketsKey(connId) });
      onCreated(created);
    },
  });

  const canSubmit = name !== "" && !nameError && !ttlError && !create.isPending;

  return (
    <Panel className="h-fit space-y-3 p-4">
      <SectionLabel>Create bucket</SectionLabel>
      <label className="block space-y-1.5">
        <span className="text-2xs text-muted">Bucket name</span>
        <input
          className="field font-mono"
          value={bucket}
          onChange={(e) => setBucket(e.target.value)}
          placeholder="assets"
        />
        {nameError && <span className="block text-2xs text-danger">{nameError}</span>}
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

function ObjectDetail({
  connId,
  bucket,
  object,
  onDeleted,
}: {
  connId: string;
  bucket: string;
  object: ObjectInfoDto;
  onDeleted: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const { readBlocked, writeBlocked } = useAccess(connId);
  const confirm = useConfirm();
  const times = useTimeFormat();

  const download = useMutation({
    mutationFn: () =>
      ipc.jetstream.getObject({ connectionId: connId, bucket, name: object.name }),
    onSuccess: (res) => downloadBase64(res.name, res.dataBase64),
  });

  // Streaming download: pick a destination path, stream in Rust (uncapped), with
  // a live progress bar. Sits alongside the small-file base64 `download` above.
  const [dl, setDl] = useState<ObjectProgress | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [streamErr, setStreamErr] = useState<string | null>(null);

  async function streamDownload(): Promise<void> {
    const picked = await save({ defaultPath: object.name, title: "Save object as" });
    if (!picked) return;
    setStreamErr(null);
    setDl(null);
    setStreaming(true);
    try {
      await ipc.jetstream.objectGetFile(
        { connectionId: connId, bucket, name: object.name, path: picked },
        setDl,
      );
    } catch (e) {
      setStreamErr(errorMessage(e));
    } finally {
      setStreaming(false);
    }
  }

  const remove = useMutation({
    mutationFn: () =>
      ipc.jetstream.deleteObject({ connectionId: connId, bucket, name: object.name }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: objectsKey(connId, bucket) });
      onDeleted();
    },
  });

  return (
    <Panel className="space-y-3 p-4">
      {/* The buttons drop below the name before it is cut to a few letters. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-[14rem] flex-1 items-center gap-2">
          <span className="truncate font-mono text-sm text-content" title={object.name}>
            {object.name}
          </span>
          <Badge tone="neutral">{formatBytes(object.size)}</Badge>
          {object.deleted && <Badge tone="danger">deleted</Badge>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            icon="check"
            onClick={() => download.mutate()}
            disabled={download.isPending || !!readBlocked}
            title={readBlocked}
          >
            {download.isPending ? "Fetching…" : "Download"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="inbox"
            onClick={() => void streamDownload()}
            disabled={streaming || !!readBlocked}
            title={readBlocked}
          >
            {streaming ? "Streaming…" : "Stream to file"}
          </Button>
          <Button
            size="sm"
            variant="danger"
            icon="trash"
            disabled={!!writeBlocked}
            title={writeBlocked}
            onClick={() => {
              void confirm({
                title: `Delete object "${object.name}"?`,
                typeName: object.name,
                description: `In bucket "${bucket}". This cannot be undone.`,
                consequences: [
                  `The stored ${formatBytes(object.size)} of data will be permanently deleted.`,
                  "Anything downloading or referencing this object will start failing.",
                ],
                confirmLabel: "Delete object",
                confirmIcon: "trash",
              }).then((ok) => {
                if (ok) remove.mutate();
              });
            }}
          >
            Delete
          </Button>
        </div>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        <dt className="text-muted">Size</dt>
        <dd className="font-mono text-content">
          {object.size.toLocaleString()} bytes ({formatBytes(object.size)})
        </dd>
        <dt className="text-muted">Modified</dt>
        <dd className="font-mono text-content" title={object.modifiedRfc3339}>
          {object.modifiedRfc3339 ? times.dateTime(object.modifiedRfc3339) : "—"}
        </dd>
        <dt className="text-muted">Digest</dt>
        <dd className="break-all font-mono text-content">{object.digest ?? "—"}</dd>
      </dl>

      {(streaming || dl) && <ProgressBar p={dl} label={`Downloading ${object.name}`} />}
      {streamErr && <p className="text-xs text-danger">{streamErr}</p>}
      {download.isError && <p className="text-xs text-danger">{errorMessage(download.error)}</p>}
      {remove.isError && <p className="text-xs text-danger">{errorMessage(remove.error)}</p>}
    </Panel>
  );
}
