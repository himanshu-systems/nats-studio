import { useEffect, useRef } from "react";
import { GLOSSARY, PAGE_GUIDES } from "../lib/pageGuides";
import { findNavItem } from "../nav";
import { IconButton } from "./ui";

/**
 * The "What is this page?" panel: what the page is for, when to use it, a
 * first try, and the words it uses. Slides over the right edge; Escape or the
 * close button dismisses it.
 */
export function PageGuidePanel({ view, onClose }: { view: string; onClose: () => void }): JSX.Element | null {
  const guide = PAGE_GUIDES[view];
  const item = findNavItem(view);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!guide || !item) return null;
  return (
    <>
      <div aria-hidden className="fixed inset-0 z-40 bg-black/10" onClick={onClose} />
      <aside
        ref={panelRef}
        role="dialog"
        aria-label={`About ${item.label}`}
        className="fixed bottom-0 right-0 top-0 z-50 flex w-[min(28rem,100vw)] animate-fade-in flex-col border-l border-border bg-surface shadow-pop"
      >
        <header className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">What is this page?</p>
            <h2 className="text-lg font-semibold text-content">{item.label}</h2>
          </div>
          <IconButton icon="x" label="Close guide" onClick={onClose} />
        </header>
        <div className="flex-1 space-y-6 overflow-auto px-5 py-5 text-sm leading-relaxed">
          <p className="text-[15px] text-content">{guide.what}</p>

          <section>
            <h3 className="mb-1.5 font-semibold text-content">Use it when</h3>
            <ul className="list-disc space-y-1 pl-5 text-muted marker:text-faint">
              {guide.when.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="mb-1.5 font-semibold text-content">Try it</h3>
            <ol className="space-y-2">
              {guide.steps.map((s, i) => (
                <li key={s} className="flex gap-3 text-muted">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/10 text-[11px] font-semibold text-accent">
                    {i + 1}
                  </span>
                  <span className="text-content">{s}</span>
                </li>
              ))}
            </ol>
          </section>

          {guide.terms.length > 0 && (
            <section>
              <h3 className="mb-1.5 font-semibold text-content">Words on this page</h3>
              <dl className="space-y-2.5">
                {guide.terms.map((t) => (
                  <div key={t}>
                    <dt className="font-medium text-content">{t}</dt>
                    <dd className="text-muted">{GLOSSARY[t]}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </div>
      </aside>
    </>
  );
}
