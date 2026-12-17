import type { Chunk } from "./chunk.ts";
import { isVector, type EmbeddingSet } from "./embed.ts";

type Query = (sql: string, params?: unknown[]) => Promise<unknown>;
export type Transaction = <Result>(work: (query: Query) => Promise<Result>) => Promise<Result>;
export const sourceCollection = "groww-official-fees";

export async function storeChunks(transaction: Transaction, chunks: Chunk[], embeddings: EmbeddingSet): Promise<number> {
  if (!chunks.length) throw new Error("There are no chunks to index.");
  if (!embeddings.model || !Number.isInteger(embeddings.dimensions) || embeddings.dimensions < 1) {
    throw new Error("Invalid embedding model or dimensions.");
  }
  const records = new Map(embeddings.entries.map((entry) => [entry.chunkId, entry]));
  if (records.size !== chunks.length || embeddings.entries.length !== chunks.length || new Set(chunks.map(({ id }) => id)).size !== chunks.length) {
    throw new Error("The chunk and embedding sets do not match. Run embed again.");
  }
  const rows = chunks.map((chunk) => {
    const entry = records.get(chunk.id);
    if (!entry || entry.textHash !== chunk.textHash || !isVector(entry.vector, embeddings.dimensions)) {
      throw new Error(`Missing or invalid embedding for chunk ${chunk.id}. Run embed again.`);
    }
    const source = chunk.source;
    return [sourceCollection, chunk.id, source.id, source.url, source.publisher, source.feeTags,
      source.checkedOn, chunk.section, chunk.page, chunk.text, chunk.tokenCount, chunk.textHash,
      embeddings.model, embeddings.dimensions, JSON.stringify(entry.vector)];
  });

  return transaction(async (query) => {
    await query("SELECT pg_advisory_xact_lock(hashtext($1::text))", [sourceCollection]);
    for (const row of rows) {
      await query(`
        INSERT INTO source_chunks (
          collection, chunk_id, source_id, source_url, publisher, fee_tags, checked_on,
          section, page, chunk_text, token_count, text_hash, embedding_model, embedding_dimensions, embedding
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::vector)
        ON CONFLICT (collection, chunk_id) DO UPDATE SET
          source_id = EXCLUDED.source_id, source_url = EXCLUDED.source_url, publisher = EXCLUDED.publisher,
          fee_tags = EXCLUDED.fee_tags, checked_on = EXCLUDED.checked_on, section = EXCLUDED.section,
          page = EXCLUDED.page, chunk_text = EXCLUDED.chunk_text, token_count = EXCLUDED.token_count,
          text_hash = EXCLUDED.text_hash, embedding_model = EXCLUDED.embedding_model,
          embedding_dimensions = EXCLUDED.embedding_dimensions, embedding = EXCLUDED.embedding
      `, row);
    }
    await query("DELETE FROM source_chunks WHERE collection = $1 AND NOT (chunk_id = ANY($2::text[]))",
      [sourceCollection, chunks.map(({ id }) => id)]);
    return rows.length;
  });
}
