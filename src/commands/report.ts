import { FrappeClient, type ReportResult, type ReportColumn, type ReportRow } from "../client.ts";
import { csvEscape } from "../output.ts";

interface ReportArgs {
  reportName: string;
  filters: Record<string, unknown>;
  format?: string;
  sparse?: boolean;  // --sparse: output objects keyed by fieldname, null/empty stripped
}

function cellValue(row: ReportRow | null | undefined, col: ReportColumn, index: number): unknown {
  if (!row) return null;
  if (Array.isArray(row)) return row[index] ?? null;
  return row[col.fieldname] ?? null;
}

export function rowsToObjects(
  columns: ReportColumn[],
  rows: (ReportRow | null | undefined)[],
  sparse: boolean,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (!row) continue;
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      const col = columns[i]!;
      const val = cellValue(row, col, i);
      if (sparse && (val === null || val === undefined || val === "")) continue;
      obj[col.fieldname] = val;
    }
    if (sparse && Object.keys(obj).length === 0) continue;
    out.push(obj);
  }
  return out;
}

export function parseReportFilters(
  filterArgs: string[],
  legacyFilters?: string | true,
): Record<string, unknown> {
  const inputs = [...filterArgs];
  if (legacyFilters !== undefined && legacyFilters !== true) {
    inputs.push(legacyFilters);
  }

  const merged: Record<string, unknown> = {};
  for (const raw of inputs) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error(`Invalid JSON in --filter: '${raw}'. Example: --filter '{"company":"Acme"}'`);
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`--filter JSON for report must be an object: --filter '{"company":"Acme"}'`);
      }
      Object.assign(merged, parsed as Record<string, unknown>);
    } else {
      const eq = trimmed.indexOf("=");
      const key = eq > 0 ? trimmed.slice(0, eq).trim() : "";
      const val = eq > 0 ? trimmed.slice(eq + 1).trim() : "";
      if (!key) {
        throw new Error(
          `Invalid report filter '${raw}'. Use JSON (--filter '{"company":"Acme"}') or key=value (--filter "company=Acme")`,
        );
      }
      merged[key] = val;
    }
  }
  return merged;
}

export async function cmdReport(client: FrappeClient, args: ReportArgs): Promise<void> {
  const result: ReportResult = await client.runReport(args.reportName, args.filters);
  const columns = Array.isArray(result?.columns) ? result.columns : [];
  const rows = Array.isArray(result?.result) ? result.result : [];
  const fmt = args.format ?? (process.stdout.isTTY ? "table" : "json");

  if (fmt === "json") {
    if (args.sparse) {
      // Convert to keyed objects with null/empty stripped — agents can navigate by fieldname
      const objects = rowsToObjects(columns, rows, true);
      process.stdout.write(JSON.stringify(objects, null, 2) + "\n");
    } else {
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    }
    return;
  }

  const validRows = rows.filter((r): r is ReportRow => r !== null && r !== undefined);

  if (!validRows.length) {
    console.log("No results.");
    return;
  }

  const stringRows = validRows.map((row) =>
    columns.map((col, i) => String(cellValue(row, col, i) ?? "")),
  );

  if (fmt === "table") {
    const labels = columns.map((c) => c.label);
    const widths = labels.map((l, i) =>
      Math.min(40, Math.max(l.length, ...stringRows.map((r) => r[i]!.length))),
    );
    const rowLine = (vals: string[]) =>
      vals.map((v, i) => v.slice(0, widths[i]!).padEnd(widths[i]!)).join("  ");

    console.log(rowLine(labels));
    console.log(widths.map((w) => "-".repeat(w)).join("  "));
    for (const row of stringRows) {
      console.log(rowLine(row));
    }
    return;
  }

  // csv
  console.log(columns.map((c) => csvEscape(c.label)).join(","));
  for (const row of stringRows) {
    console.log(row.map((v) => csvEscape(v)).join(","));
  }
}
