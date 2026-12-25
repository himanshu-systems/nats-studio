// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MessageView } from "@bindings";
import { PayloadView } from "./message";

const view = (text: string | Uint8Array, over: Partial<MessageView> = {}): MessageView => {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  return {
    seq: 1,
    subject: "a",
    headers: [],
    payloadBase64: btoa(String.fromCharCode(...bytes)),
    size: bytes.length,
    format: "text",
    compression: "none",
    preview: "",
    ts: "2026-01-01T00:00:00Z",
    ...over,
  };
};
const shown = (): string => document.querySelector("pre")!.textContent ?? "";

describe("PayloadView", () => {
  it("indents JSON without rounding large numbers", () => {
    render(<PayloadView view={view('{"id":9007199254740993,"snowflake":1234567890123456789,"price":1.50}')} />);
    expect(shown()).toBe('{\n  "id": 9007199254740993,\n  "snowflake": 1234567890123456789,\n  "price": 1.50\n}');
  });

  it("opens each message on the tab that suits it, until a tab is chosen", () => {
    const { rerender } = render(<PayloadView view={view('{"a":1}')} />);
    expect(shown()).toBe('{\n  "a": 1\n}');
    rerender(<PayloadView view={view("plain words")} />);
    expect(shown()).toBe("plain words");
    fireEvent.click(screen.getByRole("button", { name: "Base64" }));
    rerender(<PayloadView view={view('{"a":2}')} />);
    expect(shown()).toBe(btoa('{"a":2}'));
  });

  it("reads inside a gzip payload and keeps Hex on the bytes that were sent", async () => {
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    void writer.write(new TextEncoder().encode('{"order":"A-1001"}'));
    void writer.close();
    const parts: number[] = [];
    const reader = stream.readable.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(...next.value);

    render(<PayloadView view={view(new Uint8Array(parts), { format: "binary", compression: "gzip" })} />);
    await waitFor(() => expect(shown()).toBe('{\n  "order": "A-1001"\n}'));
    expect(screen.getByText(/gzip · 18 B unpacked/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "hex" }));
    expect(shown()).toContain("1f 8b 08");
  });
});
