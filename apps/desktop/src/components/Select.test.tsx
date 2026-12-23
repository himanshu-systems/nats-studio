import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRecent } from "../lib/recents";
import { Select } from "./Select";

const options = ["a", "b", "c", "d", "e", "f"].map((v) => ({ value: v, label: `stream ${v}` }));
const rows = (): string[] => screen.getAllByRole("button", { name: /^stream / }).map((b) => b.textContent!);

beforeEach(() => localStorage.clear());

describe("a dropdown that remembers", () => {
  it("lists what was picked lately first, and picking records it", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<Select recentKind="stream" value="a" onChange={onChange} options={options} />);
    await user.click(screen.getByRole("button", { name: "stream a" }));
    expect(screen.queryByText("Recently used")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "stream e" }));
    expect(onChange).toHaveBeenCalledWith("e");
    expect(loadRecent("stream")).toEqual(["e"]);

    rerender(<Select recentKind="stream" value="e" onChange={onChange} options={options} />);
    await user.click(screen.getByRole("button", { name: "stream e" }));
    expect(screen.getByText("Recently used")).toBeInTheDocument();
    // The closed control, then the one used, then the rest without it.
    expect(rows().slice(1)).toEqual(["stream e", "stream a", "stream b", "stream c", "stream d", "stream f"]);
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("e");
  });

  it("leaves a short list alone", async () => {
    localStorage.setItem("ns.recent.stream", JSON.stringify(["b"]));
    const user = userEvent.setup();
    render(<Select recentKind="stream" value="a" onChange={vi.fn()} options={options.slice(0, 3)} />);
    await user.click(screen.getByRole("button", { name: "stream a" }));
    expect(screen.queryByText("Recently used")).not.toBeInTheDocument();
  });
});
