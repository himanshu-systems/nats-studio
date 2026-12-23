import { findNavItem } from "../nav";

/** A view that has been shown, and the connection it belongs to. */
export interface Instance {
  view: string;
  /** `null` for views shared by all connections, or with none to show yet. */
  connectionId: string | null;
}

export const isScoped = (view: string): boolean => findNavItem(view)?.requiresConnection === true;

/** Connection-scoped views get their own instance per connection (isolation);
 *  global views are shared. */
export function instanceKey(view: string, activeId: string | null): string {
  return isScoped(view) ? `${view}::${activeId ?? "none"}` : view;
}

/**
 * The views to keep mounted: every one already shown plus the one in front, less
 * those whose connection has been closed. Those have nothing left to show, and
 * would only hold memory and keep polling.
 */
export function keepInstances(
  mounted: Record<string, Instance>,
  activeKey: string,
  active: Instance,
  connectionIds: string[],
): Record<string, Instance> {
  const kept = Object.entries(mounted).filter(
    ([key, i]) =>
      key === activeKey ||
      !isScoped(i.view) ||
      (i.connectionId !== null && connectionIds.includes(i.connectionId)),
  );
  if (mounted[activeKey] && kept.length === Object.keys(mounted).length) return mounted;
  return { ...Object.fromEntries(kept), [activeKey]: mounted[activeKey] ?? active };
}
