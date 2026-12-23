/**
 * How NATS subject patterns relate to each other. `*` stands for exactly one
 * word; a final `>` stands for one or more.
 */

/** Could any one subject match both patterns? */
export function subjectsOverlap(a: string, b: string): boolean {
  const at = a.split(".");
  const bt = b.split(".");
  for (let i = 0; i < Math.max(at.length, bt.length); i++) {
    const x = at[i];
    const y = bt[i];
    // `>` needs at least one more word on the other side.
    if (x === ">") return y !== undefined;
    if (y === ">") return x !== undefined;
    if (x === undefined || y === undefined) return false;
    if (x !== "*" && y !== "*" && x !== y) return false;
  }
  return true;
}

/** Is every subject that matches `inner` also matched by `outer`? */
export function subjectCovers(outer: string, inner: string): boolean {
  const o = outer.split(".");
  const i = inner.split(".");
  for (let n = 0; n < o.length; n++) {
    if (o[n] === ">") return i.length > n;
    const x = i[n];
    if (x === undefined || x === ">") return false;
    if (o[n] !== "*" && o[n] !== x) return false;
  }
  return o.length === i.length;
}

/** Why `subject` isn't a valid subject or pattern; `null` if it is. */
export function subjectError(subject: string): string | null {
  if (subject === "") return "Enter a subject.";
  if (/\s/.test(subject)) return "A subject can't contain spaces.";
  const tokens = subject.split(".");
  if (tokens.includes("")) return "Each dot needs a word on both sides.";
  if (tokens.slice(0, -1).includes(">")) return "> can only be the last word.";
  return null;
}
