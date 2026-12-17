import { isIP } from "node:net";

export type Source = {
  id: string;
  url: string;
  publisher: string;
  feeTags: string[];
  checkedOn: string | null;
  summary: { title: string; text: string } | null;
};

export type Snapshot = {
  sourceId: string;
  url: string;
  fetchedAt: string;
  contentType: string;
  bodyBase64: string;
};

const maxBytes = 15 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourceDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseSources(input: unknown): Source[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("Add the exact public document URLs to data/sources.json before running ingestion.");
  }
  const ids = new Set<string>();
  const urls = new Set<string>();
  return input.map((entry: unknown, index) => {
    if (!record(entry) || typeof entry.id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(entry.id) ||
        typeof entry.url !== "string" || typeof entry.publisher !== "string" || !entry.publisher.trim()) {
      throw new Error(`Invalid source at position ${index + 1}. Supply an id, URL, and publisher.`);
    }
    const url = new URL(entry.url);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.port ||
        !host.includes(".") || host.endsWith(".local") || host.endsWith(".localhost") || isIP(host)) {
      throw new Error(`Source ${entry.id} requires a public HTTPS document URL.`);
    }
    if (ids.has(entry.id) || urls.has(url.href)) throw new Error(`Duplicate source: ${entry.id}.`);
    const tags: unknown = entry.fee_tags ?? [];
    if (!Array.isArray(tags) || !tags.every((tag: unknown) => typeof tag === "string" && tag.trim())) {
      throw new Error(`Invalid fee_tags for ${entry.id}.`);
    }
    const checkedOn: unknown = entry.checked_on ?? null;
    if (checkedOn !== null && !sourceDate(checkedOn)) throw new Error(`Invalid checked_on for ${entry.id}.`);
    let summary: Source["summary"] = null;
    if (entry.summary !== undefined) {
      const value = entry.summary;
      if (!record(value) || typeof value.title !== "string" || !value.title.trim() ||
          typeof value.text !== "string" || !value.text.trim()) {
        throw new Error(`Invalid summary for ${entry.id}. Supply a title and text.`);
      }
      summary = { title: value.title.trim(), text: value.text.trim() };
    }
    ids.add(entry.id);
    urls.add(url.href);
    return { id: entry.id, url: url.href, publisher: entry.publisher.trim(), feeTags: tags, checkedOn, summary };
  });
}

async function readBody(response: Response, sourceId: string): Promise<Buffer> {
  if (!response.body) throw new Error(`${sourceId} returned an empty response.`);
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body.cancel();
    throw new Error(`${sourceId} exceeds the 15 MiB download limit.`);
  }
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`${sourceId} exceeds the 15 MiB download limit.`);
      }
      parts.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) throw new Error(`${sourceId} returned an empty response.`);
  return Buffer.concat(parts, total);
}

export async function scrapeSources(sources: Source[], fetchDocument: typeof fetch = fetch): Promise<Snapshot[]> {
  const snapshots: Snapshot[] = [];
  for (const source of sources) {
    if (source.summary) continue;
    const response = await fetchDocument(source.url, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(30_000),
      headers: { Accept: "text/html,application/xhtml+xml,application/pdf,text/plain" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 300 && response.status < 400) {
        throw new Error(`${source.id} redirected (HTTP ${response.status}). Provide the exact final document URL in the manifest.`);
      }
      throw new Error(`${source.id} returned HTTP ${response.status}.`);
    }
    let contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    const bytes = await readBody(response, source.id);
    if (bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) contentType = "application/pdf";
    if (!/^(text\/html|application\/xhtml\+xml|application\/pdf|text\/plain)(?:;|$)/.test(contentType)) {
      throw new Error(`${source.id} returned an unsupported content type: ${contentType || "unknown"}.`);
    }
    snapshots.push({
      sourceId: source.id,
      url: source.url,
      fetchedAt: new Date().toISOString(),
      contentType,
      bodyBase64: bytes.toString("base64"),
    });
  }
  return snapshots;
}
