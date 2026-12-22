import { describe, expect, it } from "vitest";
import { PermissionOperation, type PermissionViolationDto } from "@bindings";
import { addNotice, noticeText } from "./PermissionNotices";

const v = (over: Partial<PermissionViolationDto> = {}): PermissionViolationDto => ({
  connectionId: "c1",
  operation: PermissionOperation.Publish,
  subject: "$JS.ACK.ORDERS.puller.1.5.5.0.0",
  attributed: false,
  ...over,
});

describe("permission notices", () => {
  it("names the operation, subject and queue", () => {
    expect(noticeText(v())).toBe('The server refused publish to "$JS.ACK.ORDERS.puller.1.5.5.0.0".');
    expect(noticeText(v({ operation: PermissionOperation.Subscribe, subject: "secret.q", queue: "workers" }))).toBe(
      'The server refused subscription to "secret.q" in queue group "workers".',
    );
  });

  it("merges repeats of one refusal and keeps at most three", () => {
    let list = addNotice([], v(), 1);
    list = addNotice(list, v(), 2);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ count: 2, at: 2 });
    for (const s of ["a", "b", "c"]) list = addNotice(list, v({ subject: s }), 3);
    expect(list.map((n) => n.key.split("|")[1])).toEqual(["a", "b", "c"]);
  });
});
