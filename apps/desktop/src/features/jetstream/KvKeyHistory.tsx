import type { JSX } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ipc, KvOperation } from "@bindings";
import type { KvRevisionDto } from "@bindings";
import { useAccess } from "../../lib/access";
import { Badge, Button, SectionLabel } from "../../components/ui";
import { useConfirm } from "../../components/ConfirmDialog";
import { errorMessage } from "../messaging/message";
import { fmtAge } from "./jsFormat";
import { base64ToUtf8, historyKey } from "./kvShared";

const PREVIEW_CHARS = 200;

function preview(r: KvRevisionDto): string {
  if (r.operation !== KvOperation.Put) return r.operation === KvOperation.Purge ? "Purged" : "Deleted";
  const text = base64ToUtf8(r.valueBase64);
  if (text === null) return "Binary value";
  if (text === "") return "(empty)";
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}…` : text;
}

/** The stored revisions of one key, newest first, with a way back to an old value. */
export function KvKeyHistory({
  connId,
  bucket,
  keyName,
  keeps,
  onRestored,
}: {
  connId: string;
  bucket: string;
  keyName: string;
  /** Revisions the bucket keeps per key. */
  keeps?: number;
  onRestored: () => void;
}): JSX.Element {
  const confirm = useConfirm();
  const { writeBlocked } = useAccess(connId);
  const history = useQuery({
    queryKey: historyKey(connId, bucket, keyName),
    queryFn: () => ipc.jetstream.kvHistory({ connectionId: connId, bucket, key: keyName }),
  });
  const restore = useMutation({
    mutationFn: (r: KvRevisionDto) =>
      ipc.jetstream.kvPut({ connectionId: connId, bucket, key: keyName, valueBase64: r.valueBase64 }),
    onSuccess: onRestored,
  });
  const revisions = history.data?.revisions ?? [];

  const askRestore = (r: KvRevisionDto): void => {
    void confirm({
      title: `Restore revision ${r.revision}?`,
      description: `Of key "${keyName}" in bucket "${bucket}".`,
      consequences: ["Its value is written again as a new revision. Nothing in the history is removed by you."],
      confirmLabel: "Restore value",
      confirmIcon: "replay",
      danger: false,
    }).then((ok) => {
      if (ok) restore.mutate(r);
    });
  };

  return (
    <section className="space-y-2 border-t border-border pt-3">
      <SectionLabel>History{history.data ? ` (${revisions.length})` : ""}</SectionLabel>
      {keeps !== undefined && (
        <p className="text-2xs text-muted">
          {keeps <= 1
            ? "This bucket keeps only the latest value of each key."
            : `This bucket keeps the last ${keeps} revisions of each key.`}
        </p>
      )}
      {history.isLoading && <p className="text-xs text-muted">Loading history…</p>}
      {history.isError && <p className="text-xs text-danger">{errorMessage(history.error)}</p>}
      <ol className="space-y-1.5">
        {revisions.map((r, i) => (
          <li key={r.revision} className="rounded-lg border border-border px-2.5 py-2">
            <div className="flex items-center gap-2">
              <Badge tone="neutral">rev {r.revision}</Badge>
              <Badge tone={r.operation === KvOperation.Put ? "positive" : "danger"}>{r.operation}</Badge>
              {i === 0 && <Badge tone="accent">latest</Badge>}
              <span className="text-2xs text-muted" title={r.created}>
                {fmtAge(r.created)}
              </span>
              {i > 0 && r.operation === KvOperation.Put && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={!!writeBlocked || restore.isPending}
                  title={writeBlocked}
                  aria-label={`Restore revision ${r.revision}`}
                  onClick={() => askRestore(r)}
                >
                  Restore
                </Button>
              )}
            </div>
            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-2xs text-content">
              {preview(r)}
            </pre>
          </li>
        ))}
      </ol>
      {restore.isError && <p className="text-xs text-danger">{errorMessage(restore.error)}</p>}
    </section>
  );
}
