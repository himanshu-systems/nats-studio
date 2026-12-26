import { GLOSSARY, PAGE_GUIDES } from "../lib/pageGuides";
import { findNavItem } from "../nav";
import { Drawer } from "./Drawer";

/**
 * The "What is this page?" panel: what the page is for, when to use it, a
 * first try, and the words it uses. Slides in from the right; Escape, its close
 * button or a click beside it dismisses it.
 */
export function PageGuidePanel({
  view,
  open = true,
  onClose,
}: {
  view: string;
  open?: boolean;
  onClose: () => void;
}): JSX.Element | null {
  const guide = PAGE_GUIDES[view];
  const item = findNavItem(view);

  if (!guide || !item) return null;
  return (
    <Drawer
      open={open}
      onClose={onClose}
      label={`About ${item.label}`}
      closeLabel="Close guide"
      width="28rem"
      dim
      title={
        <>
          <p className="text-xs text-muted">What is this page?</p>
          <h2 className="text-lg font-semibold text-content">{item.label}</h2>
        </>
      }
    >
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5 text-sm leading-relaxed">
        <p className="text-base text-content">{guide.what}</p>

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
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/10 text-2xs font-semibold text-accent">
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
    </Drawer>
  );
}
