import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { chunkDocuments } from "../src/lib/ingestion/chunk.ts";
import { configuredEmbedder, embedChunks, type Embedder } from "../src/lib/ingestion/embed.ts";
import { loadDocument } from "../src/lib/ingestion/load.ts";
import { parseSources, scrapeSources } from "../src/lib/ingestion/sources.ts";
import { sourceCollection, storeChunks, type Transaction } from "../src/lib/ingestion/store.ts";

const sources = parseSources([
  { id: "first", url: "https://example.org/first", publisher: "Fixture", fee_tags: ["exit load"], checked_on: "2026-12-01" },
  { id: "second", url: "https://example.org/second", publisher: "Fixture", fee_tags: ["exit load"] },
]);

test("scraper fetches the listed URLs only and does not follow links or redirects", async () => {
  const visits: string[] = [];
  const snapshots = await scrapeSources(sources, async (url, options) => {
    assert.equal(options?.redirect, "manual");
    visits.push(String(url));
    return new Response('<main><p>Document text <a href="/unlisted">reference</a></p><img src="/asset"></main>', {
      headers: { "Content-Type": "text/html" },
    });
  });
  const loaded = await loadDocument(sources[0], snapshots[0]);
  assert.match(loaded.sections[0].text, /Document text/);
  assert.deepEqual(visits, sources.map(({ url }) => url));

  visits.length = 0;
  await assert.rejects(scrapeSources(sources, async (url) => {
    visits.push(String(url));
    return new Response(null, { status: 302, headers: { Location: "https://example.org/unlisted" } });
  }), /exact final document URL/);
  assert.deepEqual(visits, [sources[0].url]);
  assert.throws(() => parseSources([]), /exact public/);
  assert.throws(() => parseSources([{ ...sources[0], url: "file:///internal.txt" }]), /HTTPS/);
});

test("the four Groww citations load only their project-written summaries", async () => {
  const curated = parseSources(JSON.parse(await readFile("data/sources.json", "utf8")));
  assert.equal(curated.length, 4);
  assert.ok(curated.every((source) => source.summary && new URL(source.url).hostname === "groww.in"));

  const visited: string[] = [];
  const mixed = [...curated, sources[0]];
  const snapshots = await scrapeSources(mixed, async (url) => {
    visited.push(String(url));
    return new Response("A permitted test document", { headers: { "Content-Type": "text/plain" } });
  });
  assert.deepEqual(visited, [sources[0].url]);
  assert.equal(snapshots.length, 1);

  const documents = await Promise.all(curated.map((source) => loadDocument(source)));
  assert.ok(documents.every((document) => document.fetchedAt === null));
  const chunks = chunkDocuments(documents);
  assert.equal(chunks.length, 4);
  assert.deepEqual(chunks.map(({ source, text }) => [source.url, text]),
    curated.map(({ url, summary }) => [url, summary?.text]));
});

test("loader keeps headings, conditions, table labels, and verification metadata", async () => {
  const [snapshot] = await scrapeSources(sources.slice(0, 1), async () => new Response(`
    <html><title>Fee guide</title><nav>Other pages</nav><main>
    <h1>Exit load</h1><p>See the holding-period condition.</p>
    <table><tr><th>Period</th><th>Rate</th></tr><tr><td>Example period</td><td>Example rate</td></tr></table>
    <h2>Exception</h2><p>No fee for the fixture exception.</p></main></html>
  `, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
  const document = await loadDocument(sources[0], snapshot);
  assert.equal(document.source.checkedOn, "2026-12-01");
  assert.deepEqual(document.sections.map(({ title }) => title), ["Exit load", "Exception"]);
  assert.match(document.sections[0].text, /Period \| Rate/);
  assert.doesNotMatch(document.sections[0].text, /Other pages/);
  await assert.rejects(loadDocument(sources[1], snapshot), /does not match/);
});

function fixturePdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 700 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test("loader extracts PDF text and page number locally", async (context) => {
  const executable = process.env.PDFTOTEXT_BIN || "pdftotext";
  const probe = spawnSync(executable, ["-v"]);
  if (probe.error && "code" in probe.error && probe.error.code === "ENOENT") return context.skip("pdftotext is unavailable");
  if (probe.error) throw probe.error;
  const [snapshot] = await scrapeSources(sources.slice(0, 1), async () => new Response(
    new Uint8Array(fixturePdf("Public fee fixture")),
    { headers: { "Content-Type": "application/octet-stream" } },
  ));
  const loaded = await loadDocument(sources[0], snapshot);
  assert.equal(snapshot.contentType, "application/pdf");
  assert.deepEqual(loaded.sections, [{ title: "Page 1", page: 1, text: "Public fee fixture" }]);
});

test("chunking preserves source metadata, applies its token limit, and is repeatable", () => {
  const text = "₹ 🔍 Exit load example with a holding-period condition. ".repeat(110);
  const documents = [{
    source: sources[0], fetchedAt: "2026-12-01T00:00:00.000Z",
    sections: [{ title: "Conditions", text, page: 2 }],
  }];
  const chunks = chunkDocuments(documents, 125, 20);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => chunk.tokenCount <= 125 && chunk.page === 2 && chunk.source.url === sources[0].url));
  assert.ok(chunks.every((chunk) => !chunk.text.includes("\uFFFD")));
  assert.deepEqual(chunks, chunkDocuments(documents, 125, 20));
});

test("the local Hugging Face embedder preserves batch order and validates vector dimensions", async () => {
  const env = { EMBEDDING_MODEL: "fixture/embedder", EMBEDDING_DIMENSIONS: "2" };
  const embedder = configuredEmbedder(env, async (id, input) => {
    assert.equal(id, "fixture/embedder");
    assert.deepEqual(input, ["a", "b"]);
    return [[1, 0], [0, 1]];
  });
  assert.deepEqual(await embedder.embed(["a", "b"]), [[1, 0], [0, 1]]);
  const wrong = configuredEmbedder(env, async () => [[1]]);
  await assert.rejects(wrong.embed(["a"]), /configured 2 dimensions/);
});

test("MiniLM is the default and uses the same text format for documents and queries", async () => {
  const inputs: string[] = [];
  const embedder = configuredEmbedder({}, async (id, input) => {
    assert.equal(id, "sentence-transformers/all-MiniLM-L6-v2");
    inputs.push(...input);
    return input.map(() => Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0));
  });
  assert.equal(embedder.dimensions, 384);
  await embedder.embed(["Fund redemption"]);
  await embedder.embed(["Fund redemption"], "query");
  assert.deepEqual(inputs, ["Fund redemption", "Fund redemption"]);
});

test("the optional BGE model uses a query-specific instruction only for search", async () => {
  const inputs: string[] = [];
  const embedder = configuredEmbedder({ EMBEDDING_MODEL: "Xenova/bge-small-en-v1.5" }, async (id, input) => {
    assert.equal(id, "Xenova/bge-small-en-v1.5");
    inputs.push(...input);
    return input.map(() => Array.from({ length: 384 }, (_, i) => i === 0 ? 1 : 0));
  });
  await embedder.embed(["Fund redemption"]);
  await embedder.embed(["Fund redemption"], "query");
  assert.deepEqual(inputs, ["Fund redemption", "Represent this sentence for searching relevant passages: Fund redemption"]);
});

test("switching models re-embeds existing chunks even when the dimensions are identical", async () => {
  const document = { source: sources[0], fetchedAt: "2026-12-01T00:00:00.000Z",
    sections: [{ title: "Fees", text: "A fixture about stock sales", page: null }] };
  const chunks = chunkDocuments([document]);
  const old: Embedder = { model: "fixture/old", dimensions: 2, embed: async () => [[1, 0]] };
  const next: Embedder = { model: "fixture/new", dimensions: 2, embed: async () => [[0, 1]] };
  const cached = await embedChunks(chunks, old);
  const updated = await embedChunks(chunks, next, cached);
  assert.equal(updated.model, next.model);
  assert.deepEqual(updated.entries[0].vector, [0, 1]);
});

test("pgvector stores, ranks, and atomically replaces the corpus with no duplicate chunks", async () => {
  const db = await PGlite.create({ extensions: { vector } });
  try {
    await db.exec(await readFile("db/migrations/001_source_chunks.sql", "utf8"));
    const transaction: Transaction = (work) => db.transaction((tx) => work((sql, params) => tx.query(sql, params)));
    const documents = sources.map((source, index) => ({
      source, fetchedAt: "2026-12-01T00:00:00.000Z",
      sections: [{ title: "Fees", text: index === 0 ? "Exit load fixture" : "Brokerage fixture", page: null }],
    }));
    const chunks = chunkDocuments(documents);
    let calls = 0;
    const embedder: Embedder = {
      model: "deterministic-test", dimensions: 3,
      async embed(values) {
        calls += values.length;
        return values.map((text) => text.includes("Exit load") ? [1, 0, 0] : [0, 1, 0]);
      },
    };
    const embeddings = await embedChunks(chunks, embedder);
    assert.deepEqual(await embedChunks(chunks, embedder, embeddings), embeddings);
    assert.equal(calls, chunks.length);
    assert.equal(await storeChunks(transaction, chunks, embeddings), 2);
    assert.equal(await storeChunks(transaction, chunks, embeddings), 2);
    const nearest = await db.query<{ source_url: string }>(`
      SELECT source_url FROM source_chunks WHERE collection = $1
      ORDER BY embedding <=> $2::vector
    `, [sourceCollection, "[1,0,0]"]);
    assert.deepEqual(nearest.rows.map(({ source_url }) => source_url), sources.map(({ url }) => url));
    await assert.rejects(storeChunks(transaction, chunks, { ...embeddings, dimensions: 2 }), /invalid embedding/);
    const reduced = await embedChunks(chunks.slice(0, 1), embedder, embeddings);
    await storeChunks(transaction, chunks.slice(0, 1), reduced);
    let remaining = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM source_chunks WHERE collection = $1", [sourceCollection]);
    assert.equal(remaining.rows[0].count, 1);
    await assert.rejects(storeChunks(transaction, [], { ...embeddings, entries: [] }), /no chunks/);
    remaining = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM source_chunks WHERE collection = $1", [sourceCollection]);
    assert.equal(remaining.rows[0].count, 1);
  } finally {
    await db.close();
  }
});
