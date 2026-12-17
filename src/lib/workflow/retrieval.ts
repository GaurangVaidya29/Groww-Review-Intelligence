import { configuredEmbedder, isVector, type Embedder } from "../ingestion/embed.ts";
import { sourceCollection } from "../ingestion/store.ts";
import { WorkflowError, type FeeIssue, type Reference } from "./types.ts";

type Candidate = Reference & { distance: number };
export type CandidateQuery = (sql: string, params: unknown[]) => Promise<{ rows: Candidate[] }>;

const aliases: { match: RegExp; tags: string[] }[] = [
  { match: /\bexit load\b|\b(mutual fund|fund) redemption (fee|charge|deduction)\b/i, tags: ["exit load", "mutual fund redemption"] },
  { match: /\bdp\b|depository participant|demat (debit|sell)/i, tags: ["dp charges", "depository participant charges"] },
  { match: /\bbrokerage\b/i, tags: ["equity brokerage", "brokerage"] },
];

export function selectReferences(rows: Candidate[]): Reference[] {
  const sources = new Set<string>();
  const selected: Reference[] = [];
  for (const { distance, ...row } of [...rows].sort((first, second) => first.distance - second.distance)) {
    if (!Number.isFinite(distance) || distance > 0.65 || !/^\d{4}-\d{2}-\d{2}$/.test(row.checkedOn)) continue;
    let url: URL;
    try { url = new URL(row.url); } catch { continue; }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
    if (sources.has(url.href)) continue;
    sources.add(url.href);
    selected.push(row);
    if (selected.length === 2) break;
  }
  return selected;
}

export async function retrieveFee(issue: FeeIssue, query: CandidateQuery, embedder: Embedder = configuredEmbedder()): Promise<Reference[]> {
  const text = `${issue.label}\n${issue.misunderstanding}`;
  const [embedding] = await embedder.embed([text], "query");
  if (!isVector(embedding, embedder.dimensions)) throw new WorkflowError(502, "The search embedding has invalid dimensions.");
  const tags = aliases.find(({ match }) => match.test(issue.label))?.tags ?? [];
  const { rows } = await query(`
    WITH ranked AS (
      SELECT chunk_id AS id, source_url AS url, publisher, section AS title, chunk_text AS text,
             checked_on::text AS "checkedOn", embedding <=> $1::vector AS distance,
             row_number() OVER (PARTITION BY source_url ORDER BY embedding <=> $1::vector, chunk_id) AS rank
      FROM source_chunks
      WHERE collection = $2 AND embedding_model = $3 AND embedding_dimensions = $4 AND checked_on IS NOT NULL
        AND (cardinality($5::text[]) = 0 OR fee_tags && $5::text[])
    )
    SELECT id, url, publisher, title, text, "checkedOn", distance FROM ranked
    WHERE rank = 1 ORDER BY distance, id LIMIT 12
  `, [JSON.stringify(embedding), sourceCollection, embedder.model, embedder.dimensions, tags]);
  return selectReferences(rows);
}
