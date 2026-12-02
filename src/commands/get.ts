import { FrappeClient, type FrappeFilter } from "../client.ts";
import { detectFormat, printDoc, printDocs, type OutputFilterOpts } from "../output.ts";

interface GetArgs {
  doctype: string;
  name?: string;
  filters: FrappeFilter[];
  fields?: string[];
  limit: number;
  offset?: number;
  orderBy?: string;
  format?: string;
  sparse?: boolean;
  stripMeta?: boolean;
}

export async function cmdGet(client: FrappeClient, args: GetArgs): Promise<void> {
  const fmt = detectFormat(args.format);
  const opts: OutputFilterOpts = { sparse: args.sparse, stripMeta: args.stripMeta };

  if (args.name) {
    const doc = await client.getDoc(args.doctype, args.name);
    printDoc(doc, fmt, opts);
  } else {
    const docs = await client.listDocs(args.doctype, {
      filters: args.filters,
      fields: args.fields,
      limit: args.limit,
      limitStart: args.offset,
      orderBy: args.orderBy,
    });
    printDocs(docs, fmt, opts);
  }
}

// Parse --filter "status=Open", "date>=2024-01-01", "status in Open,Closed", "name like %Acme%"
const WORD_FILTER_RE = /^([A-Za-z_][A-Za-z0-9_.]*)\s+(not\s+in|not\s+like|in|like|is)\s+(.+)$/i;
const SYMBOL_FILTER_RE = /^([^=!<>]+)(!=|>=|<=|>|<|=)(.+)$/;

export function parseFilter(raw: string): FrappeFilter {
  const trimmed = raw.trim();
  const wm = WORD_FILTER_RE.exec(trimmed);
  if (wm) {
    const field = wm[1]!.trim();
    const op = wm[2]!.toLowerCase().replace(/\s+/g, " ");
    const val = wm[3]!.trim();
    if (field && val) return [field, op, val];
  }

  const m = SYMBOL_FILTER_RE.exec(trimmed);
  if (m) {
    const field = m[1]!.trim();
    const op = m[2]!.trim();
    const val = m[3]!.trim();
    if (field && val) return [field, op, val];
  }

  throw new Error(
    `Invalid filter '${raw}'. Use: field=value, field!=value, field>=value, field like %val%, field in a,b`,
  );
}
