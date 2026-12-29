import { createContext, useCallback, useContext, useState, type ReactNode, type JSX } from "react";
import { createPortal } from "react-dom";
import { useProduction } from "../lib/production";
import { useEscape } from "../lib/useEscape";
import { TypeToConfirm } from "./TypeToConfirm";
import { Button } from "./ui";

export interface ConfirmOptions {
  /** Short question, e.g. `Delete stream "orders"?`. */
  title: string;
  /** One line of extra context under the title. */
  description?: string;
  /** Bullet list of concrete "what happens" consequences. */
  consequences?: string[];
  /** The action being taken, e.g. "Delete stream" / "Terminate" — required so
   *  every call site names its actual verb instead of a generic default. */
  confirmLabel: string;
  /** Icon on the confirm button, matching the button that triggered this (e.g.
   *  "trash" for deletes, "x" for terminate). */
  confirmIcon?: string;
  cancelLabel?: string;
  /** Styles the confirm button as danger (red). Default `true`. */
  danger?: boolean;
  /** Name of the server resource being destroyed. On a connection labelled
   *  Production it has to be typed before the action is allowed. */
  typeName?: string;
}

interface Pending {
  opts: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

const Ctx = createContext<((opts: ConfirmOptions) => Promise<boolean>) | null>(null);

/**
 * App-wide confirmation dialog: `window.confirm` doesn't reliably block inside
 * Tauri's webview (it can resolve immediately without ever showing anything),
 * so irreversible actions render this real modal instead and await the user's
 * choice — with room to explain exactly what the action will do.
 */
export function ConfirmProvider({ children }: { children: ReactNode }): JSX.Element {
  const [pending, setPending] = useState<Pending | null>(null);

  const [typed, setTyped] = useState("");

  const confirm = useCallback((opts: ConfirmOptions): Promise<boolean> => {
    setTyped("");
    return new Promise((resolve) => setPending({ opts, resolve }));
  }, []);

  const settle = (ok: boolean): void => {
    pending?.resolve(ok);
    setPending(null);
  };

  const required = pending?.opts.typeName;
  const locked = required !== undefined && typed !== required;

  // Cancels the dialog only, not the panel it was opened from.
  useEscape(pending !== null, () => settle(false));

  return (
    <Ctx.Provider value={confirm}>
      {children}
      {pending &&
        createPortal(
          <div
            className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
            onClick={() => settle(false)}
          >
            <div
              role="alertdialog"
              aria-modal="true"
              aria-label={pending.opts.title}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-xl border border-border bg-surface shadow-pop"
            >
              <div className="px-5 pt-5">
                <div className="text-sm font-semibold text-content">{pending.opts.title}</div>
                {pending.opts.description && (
                  <p className="mt-1 text-xs leading-relaxed text-muted">{pending.opts.description}</p>
                )}
              </div>

              {pending.opts.consequences && pending.opts.consequences.length > 0 && (
                <ul className="mx-5 mt-3 list-disc space-y-1 pl-4 text-xs text-content marker:text-faint">
                  {pending.opts.consequences.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              )}

              {required !== undefined && (
                <form
                  className="mx-5 mt-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!locked) settle(true);
                  }}
                >
                  <TypeToConfirm name={required} value={typed} onChange={setTyped} />
                </form>
              )}

              <div className="flex justify-end gap-2 px-5 py-4">
                <Button variant="outline" size="sm" onClick={() => settle(false)}>
                  {pending.opts.cancelLabel ?? "Cancel"}
                </Button>
                <Button
                  variant={pending.opts.danger === false ? "primary" : "danger"}
                  size="sm"
                  icon={pending.opts.confirmIcon}
                  onClick={() => settle(true)}
                  disabled={locked}
                >
                  {pending.opts.confirmLabel}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </Ctx.Provider>
  );
}

/** `await confirm({ title, description, consequences })` — resolves `true` if
 *  the user confirms, `false` on Cancel / Escape / backdrop click. */
export function useConfirm(): (opts: ConfirmOptions) => Promise<boolean> {
  const ctx = useContext(Ctx);
  // Read where the action is, so a page asks by its own connection's label.
  const production = useProduction();
  const ask = useCallback(
    (opts: ConfirmOptions) => ctx!(production ? opts : { ...opts, typeName: undefined }),
    [ctx, production],
  );
  if (!ctx) throw new Error("useConfirm must be used within a ConfirmProvider");
  return ask;
}
