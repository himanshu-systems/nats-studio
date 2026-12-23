import { describe, expect, it } from "vitest";
import type { ConnInfoDto, ConsumerInfoDto, StreamInfoDto } from "@bindings";
import { consumerReceives, describeElsewhere, describeReceivers, findReceivers, findStreams } from "./subjectCheck";

function client(cid: number, subs: [string, string?][], over: Partial<ConnInfoDto> = {}): ConnInfoDto {
  return {
    cid,
    name: `app-${cid}`,
    ip: "127.0.0.1",
    port: 5000 + cid,
    subscriptionsDetail: subs.map(([subject, queue]) => ({ subject, queue })),
    ...over,
  } as ConnInfoDto;
}

const stream = (name: string, subjects: string[]) => ({ config: { name, subjects } }) as StreamInfoDto;

describe("findReceivers", () => {
  const conns = [
    client(1, [["orders.*", "workers"]]),
    client(2, [["orders.*", "workers"]]),
    client(3, [["orders.new"], ["shipping.>"]]),
    client(4, [[">"]], { account: "OTHER" }),
    client(9, [["orders.>"]], { account: "APP" }),
  ];

  it("finds matching subscriptions and counts a queue group once", () => {
    const { here, elsewhere } = findReceivers("orders.new", conns.slice(0, 3));
    expect(here.map((r) => [r.cid, r.subscription, r.queue])).toEqual([
      [3, "orders.new", undefined],
      [1, "orders.*", "workers"],
      [2, "orders.*", "workers"],
    ]);
    expect(elsewhere).toEqual([]);
    expect(describeReceivers(here)).toBe("1 subscription gets a copy, and one member of a queue group gets it");
    expect(describeReceivers([])).toBe("No connected client is subscribed");
    expect(describeReceivers([], 1)).toBe("No client in this account is subscribed");
    expect(describeReceivers(here.filter((r) => r.queue))).toBe("One member of a queue group gets it");
    expect(describeElsewhere(1)).toContain("1 subscription in another account would get it only if");
    expect(describeElsewhere(2)).toContain("2 subscriptions in other accounts");
  });

  it("keeps other accounts apart from this app's", () => {
    const { here, elsewhere } = findReceivers("orders.new", conns.slice(3), 9);
    expect(here.map((r) => [r.cid, r.isApp])).toEqual([[9, true]]);
    expect(elsewhere.map((r) => r.cid)).toEqual([4]);
  });

  it("says when a subscriber gets only part of a pattern", () => {
    const { here } = findReceivers("orders.>", conns.slice(2, 3));
    expect(here).toMatchObject([{ subscription: "orders.new", all: false }]);
  });
});

describe("findStreams and consumerReceives", () => {
  it("finds the streams that capture a subject", () => {
    const streams = [stream("ORDERS", ["orders.>"]), stream("EU", ["orders.eu.*"]), stream("SHIP", ["shipping.>"])];
    expect(findStreams("orders.eu.new", streams).map((s) => s.name)).toEqual(["ORDERS", "EU"]);
    expect(findStreams("orders.>", streams)).toMatchObject([
      { name: "ORDERS", all: true },
      { name: "EU", all: false },
    ]);
    expect(findStreams("orders", streams)).toEqual([]);
  });

  it("checks every filter a consumer has", () => {
    const c = (over: Partial<ConsumerInfoDto>) => over as ConsumerInfoDto;
    expect(consumerReceives("orders.new", c({}))).toBe(true);
    expect(consumerReceives("orders.new", c({ filterSubject: "orders.paid" }))).toBe(false);
    expect(consumerReceives("orders.new", c({ filterSubjects: ["orders.paid", "orders.new"] }))).toBe(true);
  });
});
