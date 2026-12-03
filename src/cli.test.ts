import { describe, it, expect } from "bun:test";
import {
  isVerbAllowed,
  exitCodeFor,
  debugInfo,
  parseArgs,
  validateVerbFlags,
  parsePositiveInt,
  parseNonNegativeInt,
} from "./cli.ts";
import { FrappeRequestError } from "./client.ts";
import { AuthRequiredError } from "./errors.ts";
import type { Profile } from "./config.ts";
import type { StoredToken } from "./token-store.ts";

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

describe("parseArgs", () => {
  it("boolean flag before DocType does not consume DocType", () => {
    const args = parseArgs(["next", "get", "--sparse", "SalesOrder"]);
    expect(args.app).toBe("next");
    expect(args.verb).toBe("get");
    expect(args.positional).toEqual(["Sales Order"]);
    expect(args.flags["sparse"]).toBe(true);
  });

  it("populates args.filters from repeatable --filter flags", () => {
    const args = parseArgs([
      "next",
      "get",
      "Customer",
      "--filter",
      "status=Open",
      "-f",
      "disabled=0",
    ]);
    expect(args.filters).toEqual(["status=Open", "disabled=0"]);
  });

  it("parses --order-by and --offset flags", () => {
    const args = parseArgs([
      "next",
      "get",
      "User",
      "--order-by",
      "modified desc",
      "--offset",
      "10",
    ]);
    expect(args.flags["order-by"]).toBe("modified desc");
    expect(args.flags["offset"]).toBe("10");
  });
});

describe("validateVerbFlags", () => {
  it("passes for valid verb flags", () => {
    const args = parseArgs([
      "next",
      "get",
      "User",
      "--fields",
      "name",
      "--limit",
      "5",
      "--offset",
      "1",
      "--order-by",
      "modified desc",
      "--sparse",
    ]);
    expect(() => validateVerbFlags("get", args)).not.toThrow();
  });

  it("throws Unknown flag on typo like --limt", () => {
    const args = parseArgs(["next", "get", "User", "--limt", "5"]);
    expect(() => validateVerbFlags("get", args)).toThrow("Unknown flag");
  });

  it("throws on wrong-verb flag (get with --action)", () => {
    const args = parseArgs(["next", "get", "User", "--action", "Approve"]);
    expect(() => validateVerbFlags("get", args)).toThrow("Unknown flag");
  });

  it("throws when --filter is passed to describe", () => {
    const args = parseArgs(["next", "describe", "User", "--filter", "status=Open"]);
    expect(() => validateVerbFlags("describe", args)).toThrow("--filter");
  });

  it("passes when --filter is passed to report", () => {
    const args = parseArgs(["next", "report", "General Ledger", "--filter", "company=Acme"]);
    expect(() => validateVerbFlags("report", args)).not.toThrow();
  });
});

describe("parsePositiveInt", () => {
  it("accepts positive integer strings", () => {
    expect(parsePositiveInt("1", "--limit")).toBe(1);
    expect(parsePositiveInt("20", "--limit")).toBe(20);
  });

  it("rejects 0, negative, non-numeric, and boolean true", () => {
    expect(() => parsePositiveInt("0", "--limit")).toThrow();
    expect(() => parsePositiveInt("-5", "--limit")).toThrow();
    expect(() => parsePositiveInt("abc", "--limit")).toThrow();
    expect(() => parsePositiveInt(true, "--limit")).toThrow();
  });
});

describe("parseNonNegativeInt", () => {
  it("accepts 0 and positive integer strings", () => {
    expect(parseNonNegativeInt("0", "--offset")).toBe(0);
    expect(parseNonNegativeInt("20", "--offset")).toBe(20);
  });

  it("rejects negative, non-numeric, and boolean true", () => {
    expect(() => parseNonNegativeInt("-1", "--offset")).toThrow();
    expect(() => parseNonNegativeInt("abc", "--offset")).toThrow();
    expect(() => parseNonNegativeInt(true, "--offset")).toThrow();
  });
});

