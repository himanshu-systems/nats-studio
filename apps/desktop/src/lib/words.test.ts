import { describe, expect, it } from "vitest";
import { plural } from "./words";

describe("plural", () => {
  it("counts with the right noun", () => {
    expect(plural(1, "message")).toBe("1 message");
    expect(plural(0, "message")).toBe("0 messages");
    expect(plural(20000, "message")).toBe(`${(20000).toLocaleString()} messages`);
    expect(plural(2, "entry", "entries")).toBe("2 entries");
  });
});
