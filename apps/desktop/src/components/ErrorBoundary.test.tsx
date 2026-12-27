import type { JSX } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary";

let broken = true;
function Page(): JSX.Element {
  if (broken) throw new Error("s.optStartSeq is null");
  return <p>all good</p>;
}

describe("ErrorBoundary", () => {
  it("contains a page's error and lets it be tried again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <>
        <p>sidebar</p>
        <ErrorBoundary what="Consumers">
          <Page />
        </ErrorBoundary>
      </>,
    );
    expect(screen.getByText("Consumers ran into a problem")).toBeInTheDocument();
    expect(screen.getByText("s.optStartSeq is null")).toBeInTheDocument();
    expect(screen.getByText("sidebar")).toBeInTheDocument();

    broken = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("all good")).toBeInTheDocument();
    vi.restoreAllMocks();
  });
});
