import { Fragment, type JSX } from "react";

const WILDCARDS = new Set(["*", ">"]);

/**
 * A NATS subject. The wildcards `*` and `>` are what change which messages
 * match, so they stand out from the literal words around them. Only a whole
 * token is a wildcard: in `a>b` the `>` is just part of a name.
 */
export function Subject({ value }: { value: string }): JSX.Element {
  const tokens = value.split(".");
  if (!tokens.some((t) => WILDCARDS.has(t))) return <>{value}</>;
  // Each token with the subject up to it, which tells repeated words apart.
  const parts = tokens.map((token, i) => ({ token, path: tokens.slice(0, i + 1).join(".") }));
  return (
    <>
      {parts.map(({ token, path }, i) => (
        <Fragment key={path}>
          {i > 0 && "."}
          {WILDCARDS.has(token) ? <span className="font-semibold text-accent">{token}</span> : token}
        </Fragment>
      ))}
    </>
  );
}

/** Several subjects on one line, separated by commas. */
export function Subjects({ values }: { values: string[] }): JSX.Element {
  return (
    <>
      {values.map((value, i) => (
        <Fragment key={value}>
          {i > 0 && ", "}
          <Subject value={value} />
        </Fragment>
      ))}
    </>
  );
}
