import { tmpdir } from "node:os";
import { join } from "node:path";
import { embeddingText, type Chunk } from "./chunk.ts";

export type EmbeddingRecord = { chunkId: string; textHash: string; vector: number[] };
export type EmbeddingSet = { model: string; dimensions: number; entries: EmbeddingRecord[] };

export type Embedder = {
  model: string;
  dimensions: number;
  embed: (input: string[], purpose?: "document" | "query") => Promise<number[][]>;
};

export const miniLmModel = "sentence-transformers/all-MiniLM-L6-v2";
const bgeModel = "Xenova/bge-small-en-v1.5";
const queryPrefix = "Represent this sentence for searching relevant passages: ";
type ModelRunner = (model: string, input: string[]) => Promise<unknown>;
type Extract = (input: string[]) => Promise<unknown>;
const models = new Map<string, Promise<Extract>>();

async function runHuggingFace(model: string, input: string[]): Promise<unknown> {
  let loaded = models.get(model);
  if (!loaded) {
    loaded = import("@huggingface/transformers").then(async ({ env, pipeline }) => {
      env.allowLocalModels = false;
      env.cacheDir = process.env.VERCEL ? join(tmpdir(), "groww-hf-models") : join(process.cwd(), ".cache", "huggingface");
      const extract = await pipeline("feature-extraction", model, { device: "cpu", dtype: model === miniLmModel ? "fp32" : "q8" });
      if (model === miniLmModel && extract.tokenizer) extract.tokenizer.model_max_length = 256;
      return async (texts) => (await extract(texts, { pooling: "mean", normalize: true })).tolist();
    });
    models.set(model, loaded);
    void loaded.catch(() => { if (models.get(model) === loaded) models.delete(model); });
  }
  return (await loaded)(input);
}

export function isVector(value: unknown, dimensions: number): value is number[] {
  return Array.isArray(value) && value.length === dimensions &&
    value.every((n: unknown) => typeof n === "number" && Number.isFinite(Math.fround(n))) &&
    value.some((n: number) => Math.fround(n) !== 0);
}

export function configuredEmbedder(env: Record<string, string | undefined> = process.env, runModel: ModelRunner = runHuggingFace): Embedder {
  const model = env.EMBEDDING_MODEL?.trim() || miniLmModel;
  const configuredDimensions = env.EMBEDDING_DIMENSIONS?.trim();
  const standardDimensions = model === miniLmModel || model === bgeModel ? 384 : 0;
  const dimensions = configuredDimensions ? Number(configuredDimensions) : standardDimensions;
  if (!/^[\w.-]+\/[\w.-]+$/.test(model) || !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16_000) {
    throw new Error("Set EMBEDDING_MODEL to a Hugging Face model ID and EMBEDDING_DIMENSIONS to its output size.");
  }
  return {
    model,
    dimensions,
    async embed(input, purpose = "document") {
      if (!input.length) return [];
      const texts = purpose === "query" && model === bgeModel ? input.map((text) => queryPrefix + text) : input;
      const result = await runModel(model, texts);
      if (!Array.isArray(result) || result.length !== input.length || !result.every((vector) => isVector(vector, dimensions))) {
        throw new Error(`Hugging Face embedding output does not match the configured ${dimensions} dimensions or input count.`);
      }
      return result;
    },
  };
}

export async function embedChunks(chunks: Chunk[], embedder: Embedder, cached?: EmbeddingSet): Promise<EmbeddingSet> {
  const vectors = new Map<string, number[]>();
  if (cached?.model === embedder.model && cached.dimensions === embedder.dimensions) {
    for (const entry of cached.entries) {
      if (isVector(entry.vector, embedder.dimensions)) vectors.set(entry.textHash, entry.vector);
    }
  }
  const missing = new Map<string, Chunk>();
  for (const chunk of chunks) if (!vectors.has(chunk.textHash)) missing.set(chunk.textHash, chunk);
  const pending = [...missing.values()];
  for (let offset = 0; offset < pending.length; offset += 16) {
    const batch = pending.slice(offset, offset + 16);
    const results = await embedder.embed(batch.map(embeddingText));
    if (results.length !== batch.length || results.some((vector) => !isVector(vector, embedder.dimensions))) {
      throw new Error("Embedding batch does not match the chunk count or vector dimensions.");
    }
    batch.forEach((chunk, index) => vectors.set(chunk.textHash, results[index]));
  }
  return {
    model: embedder.model,
    dimensions: embedder.dimensions,
    entries: chunks.map((chunk) => ({ chunkId: chunk.id, textHash: chunk.textHash, vector: vectors.get(chunk.textHash)! })),
  };
}
