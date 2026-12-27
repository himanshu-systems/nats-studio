import { useState, type InputHTMLAttributes, type JSX } from "react";

/**
 * A number box that can be emptied while a new number is typed. Refilling it
 * on each keystroke turned "delete the 1, type 25" into 125.
 */
export function NumberInput({
  value,
  parse,
  onValue,
  onBlur,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> & {
  value: number;
  /** The number a piece of typed text stands for, the empty text included. */
  parse: (raw: string) => number;
  onValue: (value: number) => void;
}): JSX.Element {
  // What is being typed, until the box is left.
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      {...rest}
      type="number"
      value={typed ?? String(value)}
      onChange={(e) => {
        const raw = e.target.value;
        const next = parse(raw);
        // Past the limit shows the limit at once; a short one waits for more digits.
        setTyped(Number(raw) > next ? String(next) : raw);
        onValue(next);
      }}
      onBlur={(e) => {
        setTyped(null);
        onBlur?.(e);
      }}
    />
  );
}
