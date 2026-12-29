import type { JSX } from "react";

/** The extra step before destroying something on a production connection. */
export function TypeToConfirm(props: { name: string; value: string; onChange: (value: string) => void }): JSX.Element {
  return (
    <label className="block space-y-1.5 text-xs text-content">
      <span>
        This is a <strong className="text-danger">Production</strong> connection. Type{" "}
        <code className="select-all break-all font-mono font-semibold">{props.name}</code> to continue.
      </span>
      <input
        className="field font-mono"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        aria-label={`Type ${props.name} to continue`}
        spellCheck={false}
        autoComplete="off"
      />
    </label>
  );
}
