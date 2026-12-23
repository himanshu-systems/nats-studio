import { useId, useState } from "react";
import { Icon } from "./Icon";
import { cx } from "./ui";

export interface ComboItem {
  /** What picking it fills in. */
  value: string;
  note?: string;
  noteTitle?: string;
  badge?: string;
  badgeTitle?: string;
  /** Set for a remembered one: offers to drop it. */
  onForget?: () => void;
  /** A branch with more underneath: the list stays open. */
  keepOpen?: boolean;
}

/**
 * A text input with a suggestion list. Arrow keys move, Enter or Tab picks the
 * highlighted one, Escape closes, Shift+Delete forgets a remembered one. With
 * nothing highlighted, Enter submits the surrounding form as usual.
 */
export function Combo(props: {
  value: string;
  onChange: (value: string) => void;
  items: ComboItem[];
  onFocus?: () => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  listClassName?: string;
  "aria-label": string;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const { items } = props;
  const show = open && !props.disabled && items.length > 0;
  const highlighted = show ? items[active] : undefined;

  const pick = (item: ComboItem): void => {
    props.onChange(item.value);
    setOpen(item.keepOpen === true);
    setActive(-1);
  };

  return (
    <div className={cx("relative", props.className)}>
      <input
        className={cx("field", props.inputClassName)}
        role="combobox"
        aria-label={props["aria-label"]}
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={highlighted ? `${listId}-${active}` : undefined}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        spellCheck={false}
        autoComplete="off"
        onFocus={() => {
          setOpen(true);
          props.onFocus?.();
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
          } else if ((e.key === "Enter" || e.key === "Tab") && highlighted) {
            e.preventDefault();
            pick(highlighted);
          } else if (e.key === "Delete" && e.shiftKey && highlighted?.onForget) {
            e.preventDefault();
            highlighted.onForget();
            setActive(-1);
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
          className={cx(
            "absolute left-0 top-full z-50 mt-1 max-h-72 overflow-auto rounded-lg border border-border bg-surface py-1 shadow-lg",
            props.listClassName ?? "right-0",
          )}
        >
          {items.map((item, i) => (
            <li
              key={item.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              // Keeps the input focused: its blur would close the list before the click.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(item)}
              onMouseEnter={() => setActive(i)}
              className={cx(
                "flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs",
                i === active ? "bg-accent/10" : "hover:bg-surface-2",
              )}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-content">{item.value}</span>
              {item.note && (
                <span className="shrink-0 tabular-nums text-faint" title={item.noteTitle}>
                  {item.note}
                </span>
              )}
              {item.badge && (
                <span
                  className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted"
                  title={item.badgeTitle}
                >
                  {item.badge}
                </span>
              )}
              {item.onForget && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Forget ${item.value}`}
                  title="Remove from recently used (Shift+Delete)"
                  onClick={(e) => {
                    e.stopPropagation();
                    item.onForget?.();
                  }}
                  className="shrink-0 rounded p-0.5 text-faint hover:bg-surface-2 hover:text-content"
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
