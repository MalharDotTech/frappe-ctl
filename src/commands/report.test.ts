import { describe, it, expect, spyOn, afterEach } from "bun:test";
import { FrappeClient } from "../client.ts";
import { cmdReport, rowsToObjects, parseReportFilters } from "./report.ts";
import { reportResponse } from "../__fixtures__/api-responses.ts";
import { captureOutput } from "../__fixtures__/test-helpers.ts";

function mockFetch(body: unknown, status = 200) {
  return spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  );
}

const client = new FrappeClient({ url: "http://test.localhost", apiKey: "k", apiSecret: "s" });

describe("cmdReport CSV escaping", () => {
  afterEach(() => {
    spyOn(globalThis, "fetch").mockRestore();
    spyOn(console, "log").mockRestore();
  });

  it("escapes commas, quotes, and newlines in headers and rows", async () => {
    spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: {
            columns: [
              { fieldname: "name", label: "Customer, Name", fieldtype: "Data" },
              { fieldname: "note", label: 'Note "Raw"', fieldtype: "Data" },
            ],
            result: [
              ['Acme, "Inc."', "line1\nline2"],
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const lines: string[] = [];
    spyOn(console, "log").mockImplementation((line: unknown) => {
      lines.push(String(line));
    });

    await cmdReport(client, { reportName: "Test Report", filters: {}, format: "csv" });

    expect(lines).toEqual([
      '"Customer, Name","Note ""Raw"""',
      '"Acme, ""Inc.""","line1\nline2"',
    ]);
  });

  it("renders object-shaped rows in json --sparse, table, and csv", async () => {
    const objectReport = {
      message: {
        columns: [
          { label: "Item", fieldname: "item_code", fieldtype: "Link" },
          { label: "Qty", fieldname: "bal_qty", fieldtype: "Float" },
          { label: "Notes", fieldname: "notes", fieldtype: "Data" },
        ],
        result: [
          { item_code: "ITEM-001", bal_qty: 12, notes: "" },
          { item_code: null, bal_qty: null, notes: "" }, // empty row dropped in --sparse
        ],
      },
    };

    mockFetch(objectReport);
    const { lines, restore } = captureOutput();
    try {
      await cmdReport(client, { reportName: "Stock Balance", filters: {}, format: "json", sparse: true });
    } finally {
      restore();
    }
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>[];
    expect(parsed).toEqual([{ item_code: "ITEM-001", bal_qty: 12 }]);

    mockFetch(objectReport);
    const logs: string[] = [];
    spyOn(console, "log").mockImplementation((m) => logs.push(String(m)));
    await cmdReport(client, { reportName: "Stock Balance", filters: {}, format: "table" });
    expect(logs.join("\n")).toContain("ITEM-001");
    expect(logs.join("\n")).toContain("12");
  });

  it("handles null report result cleanly in json --sparse and table modes", async () => {
    const nullReport = { message: { columns: [], result: null } };

    mockFetch(nullReport);
    const { lines, restore } = captureOutput();
    try {
      await cmdReport(client, { reportName: "Serial No Status", filters: {}, format: "json", sparse: true });
    } finally {
      restore();
    }
    expect(JSON.parse(lines[0]!)).toEqual([]);

    mockFetch(nullReport);
    const logs: string[] = [];
    spyOn(console, "log").mockImplementation((m) => logs.push(String(m)));
    await cmdReport(client, { reportName: "Serial No Status", filters: {}, format: "table" });
    expect(logs).toEqual(["No results."]);
  });
});

describe("rowsToObjects", () => {
  const cols = [
    { label: "Project", fieldname: "project", fieldtype: "Link" },
    { label: "Amount", fieldname: "amount", fieldtype: "Currency" },
  ];

  it("converts array rows and object rows identically", () => {
    const out = rowsToObjects(
      cols,
      [
        ["PROJ-1", 500],
        { project: "PROJ-2", amount: 900 },
        { project: null, amount: "" },
        null,
      ],
      true,
    );
    expect(out).toEqual([
      { project: "PROJ-1", amount: 500 },
      { project: "PROJ-2", amount: 900 },
    ]);
  });
});

describe("parseReportFilters", () => {
  it("parses JSON object from --filter", () => {
    expect(parseReportFilters(['{"company":"Acme","from_date":"2026-01-01"}'])).toEqual({
      company: "Acme",
      from_date: "2026-01-01",
    });
  });

  it("parses repeatable key=value filters", () => {
    expect(parseReportFilters(["company=Acme", "warehouse=Stores - A"])).toEqual({
      company: "Acme",
      warehouse: "Stores - A",
    });
  });

  it("supports legacy --filters alias and merges with --filter", () => {
    expect(parseReportFilters(["warehouse=Main"], '{"company":"Acme"}')).toEqual({
      warehouse: "Main",
      company: "Acme",
    });
  });

  it("throws on invalid JSON or invalid key=value", () => {
    expect(() => parseReportFilters(["{bad"])).toThrow("Invalid JSON");
    expect(() => parseReportFilters(["notafilter"])).toThrow("Invalid report filter");
  });
});
