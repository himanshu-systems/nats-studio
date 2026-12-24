import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Button, IconButton } from "./ui";

describe("buttons inside a form", () => {
  it("submit it only when they say so", async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const user = userEvent.setup();
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="name" />
        <IconButton icon="copy" label="Copy" />
        <Button>Browse</Button>
        <Button type="submit">Create</Button>
      </form>,
    );
    await user.click(screen.getByRole("button", { name: "Copy" }));
    await user.click(screen.getByRole("button", { name: "Browse" }));
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("leaves Enter in a field to the submit button, not an earlier one", async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const onCopy = vi.fn();
    const user = userEvent.setup();
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="name" />
        <IconButton icon="copy" label="Copy" onClick={onCopy} />
        <Button type="submit">Create</Button>
      </form>,
    );
    await user.type(screen.getByRole("textbox", { name: "name" }), "x{Enter}");
    expect(onCopy).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
