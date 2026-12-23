import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useListChoice } from "./useListChoice";

const later = () => Date.now() + 1000;

function choose(names: string[]) {
  const onGone = vi.fn();
  const hook = renderHook(({ list, at }) => useListChoice(list, at, onGone), {
    initialProps: { list: names, at: 1 },
  });
  return { ...hook, onGone };
}

describe("useListChoice", () => {
  it("shows the first, and stays on it when the order changes", () => {
    const { result, rerender } = choose(["a", "b"]);
    expect(result.current.chosen).toBe("a");
    rerender({ list: ["b", "a"], at: 2 });
    expect(result.current.chosen).toBe("a");
  });

  it("drops one deleted elsewhere, and says which", () => {
    const { result, rerender, onGone } = choose(["a", "b"]);
    act(() => result.current.pick("b"));
    rerender({ list: ["a"], at: later() });
    expect(result.current.chosen).toBe("a");
    expect(result.current.gone).toBe("b");
    expect(onGone).toHaveBeenCalledTimes(1);
    act(() => result.current.pick("a"));
    expect(result.current.gone).toBeNull();
  });

  it("keeps one just created until a newer listing has been read", () => {
    const { result, rerender, onGone } = choose(["a"]);
    act(() => result.current.pick("new"));
    rerender({ list: ["a"], at: 2 }); // read before the pick
    expect(result.current.chosen).toBe("new");
    rerender({ list: ["a", "new"], at: later() });
    expect(result.current.chosen).toBe("new");
    expect(onGone).not.toHaveBeenCalled();
  });

  it("has nothing to show once the list is empty", () => {
    const { result, rerender } = choose(["a"]);
    rerender({ list: [], at: later() });
    expect(result.current.chosen).toBeNull();
    expect(result.current.gone).toBe("a");
  });
});

describe("useListChoice with recently used names", () => {
  it("opens on the one used last that still exists", () => {
    localStorage.setItem("ns.recent.stream", JSON.stringify(["deleted", "b", "c"]));
    const { result } = renderHook(() => useListChoice(["a", "b", "c"], 1, undefined, "stream"));
    expect(result.current.chosen).toBe("b");
    localStorage.clear();
  });
});
