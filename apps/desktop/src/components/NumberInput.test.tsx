// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type JSX } from "react";
import { describe, expect, it } from "vitest";
import { NumberInput } from "./NumberInput";

const clamp = (raw: string): number => Math.min(100, Math.max(1, Math.floor(Number(raw)) || 1));

function Box(): JSX.Element {
  const [n, setN] = useState(1);
  return (
    <>
      <NumberInput aria-label="Count" value={n} parse={clamp} onValue={setN} />
      <button type="button">Send {n}</button>
    </>
  );
}

describe("NumberInput", () => {
  it("lets the number be deleted and typed again", async () => {
    const user = userEvent.setup();
    render(<Box />);
    const box = screen.getByRole("spinbutton", { name: "Count" });
    await user.clear(box);
    expect(box).toHaveValue(null);
    await user.type(box, "25");
    expect(box).toHaveValue(25);
    expect(screen.getByRole("button")).toHaveTextContent("Send 25");
  });

  it("stops at the limit, and fills an empty box when it is left", async () => {
    const user = userEvent.setup();
    render(<Box />);
    const box = screen.getByRole("spinbutton", { name: "Count" });
    await user.clear(box);
    await user.type(box, "999");
    expect(box).toHaveValue(100);
    await user.clear(box);
    await user.tab();
    expect(box).toHaveValue(1);
    expect(screen.getByRole("button")).toHaveTextContent("Send 1");
  });
});
