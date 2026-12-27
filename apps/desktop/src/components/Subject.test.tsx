import type { JSX } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Subject, Subjects } from "./Subject";

const marked = (node: JSX.Element): string[] => {
  const { container } = render(node);
  return [...container.querySelectorAll("span")].map((s) => s.textContent ?? "");
};

describe("Subject", () => {
  it("shows the subject as written", () => {
    expect(render(<Subject value="orders.*.created.>" />).container).toHaveTextContent("orders.*.created.>");
  });

  it("marks only whole-token wildcards", () => {
    expect(marked(<Subject value="orders.*.created.>" />)).toEqual(["*", ">"]);
    expect(marked(<Subject value="a>b.c*.plain" />)).toEqual([]);
  });

  it("marks the wildcards of every subject in a list", () => {
    expect(marked(<Subjects values={["orders.eu.>", "orders.us.>"]} />)).toEqual([">", ">"]);
  });
});
