import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LongList } from "./LongList";

const items = Array.from({ length: 100_000 }, (_, i) => `key.${i}`);

describe("LongList", () => {
  it("draws only the rows near the view, and reaches the rest by scrolling", () => {
    render(
      <LongList items={items} rowHeight={28} keyOf={(k) => k} label="keys">
        {(k) => <span>{k}</span>}
      </LongList>,
    );
    const list = screen.getByRole("list", { name: "keys" });
    expect(screen.getByText("key.0")).toBeInTheDocument();
    expect(list.querySelectorAll("span").length).toBeLessThan(100);

    Object.defineProperty(list, "scrollTop", { value: 28 * 50_000, configurable: true });
    fireEvent.scroll(list);
    expect(screen.getByText("key.50000")).toBeInTheDocument();
    expect(screen.queryByText("key.0")).not.toBeInTheDocument();

    Object.defineProperty(list, "scrollTop", { value: 28 * 100_000, configurable: true });
    fireEvent.scroll(list);
    expect(screen.getByText("key.99999")).toBeInTheDocument();
  });
});
