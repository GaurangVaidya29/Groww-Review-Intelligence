import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import pg from "pg";
import { chunkDocuments, type Chunk } from "../src/lib/ingestion/chunk.ts";
import { configuredEmbedder, embedChunks, miniLmModel, type EmbeddingSet } from "../src/lib/ingestion/embed.ts";
import { loadDocument, type LoadedDocument } from "../src/lib/ingestion/load.ts";
import { parseSources, scrapeSources, type Snapshot } from "../src/lib/ingestion/sources.ts";
import { storeChunks, type Transaction } from "../src/lib/ingestion/store.ts";

const manifest = "data/sources.json";
const raw = "data/raw/snapshots.json";
const loaded = "data/processed/documents.json";
const chunkFile = "data/processed/chunks.json";
const vectorFile = "data/processed/embeddings.json";

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readJson<T>(path: string): Promise<T> {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, "")) as T;
  } catch (error) {
    if (missing(error)) throw new Error(`Missing ${path}. Complete the preceding ingestion stage first.`, { cause: error });
    throw error;
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function database(): pg.Pool {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL to a PostgreSQL database with pgvector support in .env.");
  return new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 });
}

async function upsert(chunks: Chunk[], embeddings: EmbeddingSet): Promise<number> {
  const pool = database();
  const transaction: Transaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work((sql, params) => client.query(sql, params));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  try {
    return await storeChunks(transaction, chunks, embeddings);
  } finally {
    await pool.end();
  }
}

async function run() {
  for (const file of [".env.local", ".env"]) {
    try {
      loadEnvFile(file);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }

  const step = process.argv[2];
  if (step === "migrate") {
    const pool = database();
    try {
      const directory = "db/migrations";
      for (const file of (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort()) {
        await pool.query(await readFile(`${directory}/${file}`, "utf8"));
        console.log(`Applied ${file}.`);
      }
    } finally {
      await pool.end();
    }
    return;
  }

  const stages = ["scrape", "load", "chunk", "embed", "store"];
  if (step !== "all" && !stages.includes(step)) throw new Error(`Choose one stage: ${stages.join(", ")}, migrate, or all.`);
  const sources = parseSources(await readJson(manifest));
  const config = step === "all" || step === "embed" ? configuredEmbedder() : undefined;
  if (step === "all" && !process.env.DATABASE_URL) throw new Error("Set DATABASE_URL before running the entire pipeline.");
  await Promise.all([mkdir("data/raw", { recursive: true }), mkdir("data/processed", { recursive: true })]);
  const runs = (stage: string) => step === stage || step === "all";

  if (runs("scrape")) {
    const snapshots = await scrapeSources(sources);
    if (snapshots.length) {
      await writeJson(raw, snapshots);
      console.log(`Saved ${snapshots.length} permitted document snapshots to ${raw}.`);
    }
    const citationCount = sources.length - snapshots.length;
    if (citationCount) console.log(`Skipped downloading ${citationCount} citation-only sources with local summaries.`);
  }
  if (runs("load")) {
    const snapshots = sources.some((source) => !source.summary) ? await readJson<Snapshot[]>(raw) : [];
    const byId = new Map(snapshots.map((snapshot) => [snapshot.sourceId, snapshot]));
    const documents = await Promise.all(sources.map((source) => loadDocument(source, byId.get(source.id))));
    await writeJson(loaded, documents);
    console.log(`Loaded ${documents.length} clean documents into ${loaded}.`);
  }
  if (runs("chunk")) {
    const documents = await readJson<LoadedDocument[]>(loaded);
    if (JSON.stringify(documents.map(({ source }) => source)) !== JSON.stringify(sources)) {
      throw new Error("The source manifest changed. Run scrape and load before chunking.");
    }
    const model = (config ?? configuredEmbedder()).model;
    const chunks = model === miniLmModel ? chunkDocuments(documents, 200, 30) : chunkDocuments(documents);
    await writeJson(chunkFile, chunks);
    console.log(`Wrote ${chunks.length} chunks to ${chunkFile}.`);
  }
  if (runs("embed") || runs("store")) {
    const chunks = await readJson<Chunk[]>(chunkFile);
    const uniqueSources = [...new Map(chunks.map(({ source }) => [source.id, source])).values()];
    if (JSON.stringify(uniqueSources) !== JSON.stringify(sources)) {
      throw new Error("The chunks do not match the source manifest. Run the preceding stages again.");
    }
    if (config) {
      let cached: EmbeddingSet | undefined;
      try {
        cached = await readJson<EmbeddingSet>(vectorFile);
      } catch (error) {
        if (!(error instanceof Error && missing(error.cause))) throw error;
      }
      const vectors = await embedChunks(chunks, config, cached);
      await writeJson(vectorFile, vectors);
      console.log(`Prepared ${vectors.entries.length} vectors using ${vectors.model}.`);
    }
    if (runs("store")) {
      const vectors = await readJson<EmbeddingSet>(vectorFile);
      const expected = config ?? configuredEmbedder();
      if (expected.model !== vectors.model || expected.dimensions !== vectors.dimensions) {
        throw new Error("The configured model or dimensions changed. Run embed before storing.");
      }
      const indexed = await upsert(chunks, vectors);
      console.log(`Indexed ${indexed} chunks in PostgreSQL.`);
    }
  }
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Ingestion failed.");
  process.exitCode = 1;
});
