import { describe, it, expect, spyOn, afterEach } from "bun:test";
import { FrappeClient } from "../client.ts";
import { cmdGet, parseFilter } from "./get.ts";
import { captureOutput } from "../__fixtures__/test-helpers.ts";

// parseFilter is pure — no mocks needed, exhaustive coverage is cheap

describe("parseFilter", () => {
  it("parses = operator", () => {
    expect(parseFilter("status=Open")).toEqual(["status", "=", "Open"]);
  });

  it("parses != operator", () => {
    expect(parseFilter("status!=Cancelled")).toEqual(["status", "!=", "Cancelled"]);
  });

  it("parses >= operator", () => {
    expect(parseFilter("grand_total>=10000")).toEqual(["grand_total", ">=", "10000"]);
  });

  it("parses <= operator", () => {
    expect(parseFilter("grand_total<=50000")).toEqual(["grand_total", "<=", "50000"]);
  });

  it("parses > operator", () => {
    expect(parseFilter("idx>0")).toEqual(["idx", ">", "0"]);
  });

  it("parses < operator", () => {
    expect(parseFilter("idx<100")).toEqual(["idx", "<", "100"]);
  });

  it("parses word operators (like, not like, in, not in, is)", () => {
    expect(parseFilter("customer like %Acme%")).toEqual(["customer", "like", "%Acme%"]);
    expect(parseFilter("customer NOT LIKE %Test%")).toEqual(["customer", "not like", "%Test%"]);
    expect(parseFilter("status in Open,Closed")).toEqual(["status", "in", "Open,Closed"]);
    expect(parseFilter("status not in Draft,Cancelled")).toEqual(["status", "not in", "Draft,Cancelled"]);
    expect(parseFilter("owner is set")).toEqual(["owner", "is", "set"]);
  });

  it("trims whitespace around field and value", () => {
    expect(parseFilter("  status = Open  ")).toEqual(["status", "=", "Open"]);
  });

  it("allows value with spaces (e.g. customer name)", () => {
    expect(parseFilter("customer=Magic Peacock Studio")).toEqual([
      "customer",
      "=",
      "Magic Peacock Studio",
    ]);
  });

  it("allows value with = in it (e.g. base64)", () => {
    expect(parseFilter("token=abc=def")).toEqual(["token", "=", "abc=def"]);
  });

  it("throws on invalid filter with no operator", () => {
    expect(() => parseFilter("justafieldname")).toThrow("Invalid filter");
  });

  it("throws on empty value after operator", () => {
    expect(() => parseFilter("status=   ")).toThrow("Invalid filter");
  });

  it("throws and mentions the bad input in error message", () => {
    let msg = "";
    try {
      parseFilter("bad-input");
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain("bad-input");
  });
});

describe("cmdGet — offset and orderBy", () => {
  afterEach(() => spyOn(globalThis, "fetch").mockRestore());

  it("forwards offset as limit_start and orderBy as order_by", async () => {
    const spy = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), { status: 200 }),
    );
    const client = new FrappeClient({ url: "http://test.localhost", apiKey: "k", apiSecret: "s" });
    const { restore } = captureOutput();
    try {
      await cmdGet(client, {
        doctype: "Sales Order",
        filters: [],
        limit: 10,
        offset: 20,
        orderBy: "modified desc",
        format: "json",
      });
    } finally {
      restore();
    }

    const [url] = spy.mock.calls[0] as [string];
    expect(url).toContain("limit_page_length=10");
    expect(url).toContain("limit_start=20");
    expect(url).toContain("order_by=modified+desc");
  });
});
