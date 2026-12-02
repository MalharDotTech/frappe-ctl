import { describe, it, expect } from "bun:test";
import { parseArgs } from "./cli.ts";

describe("parseArgs DocType normalization", () => {
  it("preserves real Frappe PascalCase DocTypes", () => {
    for (const dt of ["DocType", "ToDo", "WebPage", "DocField", "DocPerm", "DocShare"]) {
      const parsed = parseArgs(["core", "get", dt]);
      expect(parsed.positional[0]).toBe(dt);
    }
  });

  it("splits PascalCase shorthand into Title Case for multi-word DocTypes", () => {
    expect(parseArgs(["next", "get", "SalesOrder"]).positional[0]).toBe("Sales Order");
    expect(parseArgs(["next", "get", "SalesInvoice"]).positional[0]).toBe("Sales Invoice");
  });
});
