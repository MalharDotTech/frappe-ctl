import { describe, it, expect, spyOn, afterEach } from "bun:test";
import { FrappeClient } from "../client.ts";
import { cmdReport } from "./report.ts";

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
});
