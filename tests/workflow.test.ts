import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { chunkDocuments } from "../src/lib/ingestion/chunk.ts";
import { embedChunks, type Embedder } from "../src/lib/ingestion/embed.ts";
import { loadDocument } from "../src/lib/ingestion/load.ts";
import { parseSources } from "../src/lib/ingestion/sources.ts";
import { storeChunks } from "../src/lib/ingestion/store.ts";
import { runApprovedTools } from "../src/lib/workflow/actions.ts";
import { buildRun, configuredModel, countWords, type JsonModel } from "../src/lib/workflow/generate.ts";
import { respond } from "../src/lib/workflow/http.ts";
import { repository, type Sql, type Transaction } from "../src/lib/workflow/repository.ts";
import { retrieveFee, selectReferences } from "../src/lib/workflow/retrieval.ts";
import { readReviews } from "../src/lib/workflow/reviews.ts";
import { requireSameOrigin, sessionOwner, startSession } from "../src/lib/workflow/session.ts";
import type { FeeIssue, Reference } from "../src/lib/workflow/types.ts";

const now = new Date("2026-12-17T12:00:00Z");
const rows = [
  "I saw a DP charge after a stock sale.",
  "What is this DP fee when I sell shares?",
  "The app took a while to open.",
  "Please show my previous support chats.",
];
const csv = ["date,review_text", ...rows.map((text, i) => `2026-11-${15 + i},${text}`),
  `2026-11-19,${rows[0]}`, "2020-01-01,Out of range review"].join("\n");

const issue: FeeIssue = { label: "DP charges", misunderstanding: "Users see a fee after stock sales and are unsure why.", evidence: [] };
const analysis = {
  assignments: ["Pricing", "Pricing", "Performance", "Support"].map((theme, i) => [`R${i + 1}`, theme]),
  quotes: rows.slice(0, 3).map((excerpt, i) => ({ reviewId: `R${i + 1}`, excerpt })),
  fee: { ...issue, evidence: rows.slice(0, 2).map((excerpt, i) => ({ reviewId: `R${i + 1}`, excerpt })) },
};
const pulse = { summary: "Pricing confusion was the most common theme in these reviews.", observation: "Two reviews ask why a fee appeared after a sale.",
  actions: ["Explain the fee on the order summary.", "Label it in transaction history.", "Add a help link near the sell confirmation."] };

test("the chat adapter uses only Groq even if an older generic endpoint is supplied", async () => {
  const model = configuredModel({ GROQ_API_KEY: "fixture-key", GROQ_MODEL: "openai/gpt-oss-20b", LLM_ENDPOINT: "https://example.org/unused" },
    async (url, options) => {
      assert.equal(String(url), "https://api.groq.com/openai/v1/chat/completions");
      assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer fixture-key");
      const body = JSON.parse(String(options?.body));
      assert.equal(body.model, "openai/gpt-oss-20b");
      assert.deepEqual(body.response_format, { type: "json_object" });
      assert.equal(body.max_completion_tokens, 620);
      assert.equal(body.reasoning_effort, "low");
      return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    });
  assert.deepEqual(await model("Return a simple result.", { example: true }), { ok: true });
  assert.throws(() => configuredModel({}), /GROQ_API_KEY/);
});

test("a short Groq limit retries the same request with the same token budget", async () => {
  const requests: string[] = [];
  const model = configuredModel({ GROQ_API_KEY: "fixture-key", GROQ_MODEL: "qwen/qwen3.8-27b" }, async (_url, options) => {
    requests.push(String(options?.body));
    return requests.length === 1
      ? Response.json({ error: { message: "Limit 1000, Used 850, Requested 280 for OTPM" } }, { status: 429, headers: { "Retry-After": "0" } })
      : Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  });
  assert.deepEqual(await model("Explain this fee.", { fee: "DP" }, 280), { ok: true });
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(JSON.parse(requests[0]).max_completion_tokens, 280);
});

test("Groq cooldowns and requests larger than the provider limit are actionable HTTP errors", async () => {
  const env = { GROQ_API_KEY: "fixture-key" };
  const throttled = configuredModel(env, async () => Response.json(
    { error: { message: "Limit 1000, Used 920, Requested 280 for OTPM" } }, { status: 429, headers: { "Retry-After": "45" } },
  ));
  const response = await respond(async () => { await throttled("Explain a fee.", {}); return new Response(); });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "45");
  assert.match((await response.json()).error, /45 seconds/);

  let attempts = 0;
  const oversized = configuredModel(env, async () => {
    attempts++;
    return Response.json({ error: { message: "Limit 1,000, Used 0, Requested 2,200 for OTPM" } },
      { status: 429, headers: { "Retry-After": "0" } });
  });
  await assert.rejects(oversized("Classify reviews.", {}), /fewer or shorter reviews/);
  assert.equal(attempts, 1);
});

function modelFor(references: Reference[], change: { unsupported?: boolean; fabricated?: boolean; invalidCitation?: boolean } = {}): JsonModel {
  return async (instruction) => {
    if (instruction.startsWith("Classify")) {
      return change.fabricated ? { ...analysis, quotes: [{ reviewId: "R1", excerpt: "This quote was invented." }, ...analysis.quotes.slice(1)] } : analysis;
    }
    if (instruction.startsWith("Write a neutral")) return change.unsupported ? { status: "conflicting", bullets: [] } : {
      status: "supported", bullets: references.map((_, i) => ({ text: `Fixture explanation ${i + 1}.`, sourceIds: [change.invalidCitation && i === 1 ? "invented" : `S${i + 1}`] })),
    };
    return pulse;
  };
}

test("CSV analysis excludes old rows and duplicates and validates verbatim evidence", async () => {
  const input = readReviews(csv, now);
  assert.equal(input.reviews.length, 4);
  assert.equal(input.duplicates, 1);
  assert.equal(input.skipped, 1);
  assert.throws(() => readReviews("date,wrong_name\n2026-12-16,review", now), /review_text/);
  await assert.rejects(buildRun(input, modelFor([], { fabricated: true }), async () => []), /unverifiable/);
  const sparse = await buildRun(input, async () => ({ ...analysis, fee: { ...analysis.fee, evidence: analysis.fee.evidence.slice(0, 1) } }), async () => {
    assert.fail("A single fee mention must not trigger retrieval");
  });
  assert.equal(sparse.preview, null);
  assert.match(sparse.blockedReason ?? "", /two distinct reviews/);
});

test("retrieval selection keeps one chunk per canonical URL and skips weak or unverified matches", () => {
  const ref = { id: "ref-a", url: "https://example.org/dp", title: "DP", text: "Fixture", publisher: "Fixture", checkedOn: "2026-12-17" };
  const result = selectReferences([
    { ...ref, distance: 0.1 }, { ...ref, id: "ref-b", url: `${ref.url}/#details`, distance: 0.2 },
    { ...ref, id: "ref-c", url: "https://example.org/weak", distance: 0.9 },
    { ...ref, id: "ref-d", url: "https://example.org/not-checked", distance: 0.4, checkedOn: "" },
    { ...ref, id: "ref-e", url: "https://example.org/second", distance: 0.3 },
  ]);
  assert.deepEqual(result.map(({ id }) => id), ["ref-a", "ref-e"]);
});

test("source coverage, contradictions, and invented citations cannot produce an approvable preview", async () => {
  const input = readReviews(csv, now);
  const refs = ["source-a", "source-b"].map((id) => ({ id, url: `https://example.org/${id}`, publisher: "Fixture", title: id, text: "Fixture", checkedOn: "2026-12-17" }));
  assert.equal((await buildRun(input, modelFor([]), async () => refs.slice(0, 1))).preview, null);
  assert.equal((await buildRun(input, modelFor(refs, { unsupported: true }), async () => refs)).preview, null);
  await assert.rejects(buildRun(input, modelFor(refs, { invalidCitation: true }), async () => refs), /invalid or incomplete/);
});

test("review data becomes a retrieved preview and approved MCP artifacts, with independent retry", async () => {
  const database = await PGlite.create({ extensions: { vector } });
  try {
    for (const file of ["001_source_chunks.sql", "002_review_workflow.sql"]) await database.exec(await readFile(`db/migrations/${file}`, "utf8"));
    const query: Sql = (text, params) => database.query(text, params);
    const transaction: Transaction = (work) => database.transaction((tx) => work((text, params) => tx.query(text, params)));
    const repo = repository(query, transaction);

    const sources = parseSources(JSON.parse(await readFile("data/sources.json", "utf8")));
    const chunks = chunkDocuments(await Promise.all(sources.map((source) => loadDocument(source))));
    const embedder: Embedder = {
      model: "retrieval-test", dimensions: 3,
      async embed(text) { return text.map((item) => /dp fee|dp charges|demat|depository/i.test(item) ? [1, 0, 0] : [0, 1, 0]); },
    };
    await storeChunks(transaction, chunks, await embedChunks(chunks, embedder));
    const references = await retrieveFee(issue, query, embedder);
    assert.equal(references.length, 2);
    assert.ok(references.every(({ url }) => url.includes("dp-charges") || url.endsWith("/pricing")));
    const payload = await buildRun(readReviews(csv, now), modelFor(references), (fee) => retrieveFee(fee, query, embedder));
    assert.deepEqual(payload.analysis.themes[0], { label: "Pricing", count: 2 });
    assert.ok(payload.preview && countWords(payload.preview.pulse) <= 250);
    assert.equal(payload.preview?.lastChecked, "2026-12-17");
    assert.deepEqual(payload.preview?.explainer.flatMap(({ sourceIds }) => sourceIds), references.map(({ id }) => id));

    const owner = randomUUID();
    const stranger = randomUUID();
    const run = await repo.save(owner, payload);
    assert.equal(await repo.read(stranger, run.id), null);
    await assert.rejects(runApprovedTools(repo, owner, run.id), /approve/i);
    await assert.rejects(repo.approve(owner, run.id, randomUUID()), /changed/);
    assert.deepEqual(await repo.library(owner), { notes: [], drafts: [] });
    await repo.approve(owner, run.id, run.version);
    const partial = await runApprovedTools({ ...repo, execute: (session, id, tool) => {
      if (tool === "create_email_draft") throw new Error("Simulated draft failure");
      return repo.execute(session, id, tool);
    } }, owner, run.id);
    assert.equal(partial?.tools.find(({ tool }) => tool === "append_notes_entry")?.status, "succeeded");
    assert.equal(partial?.tools.find(({ tool }) => tool === "create_email_draft")?.status, "failed");
    await runApprovedTools(repo, owner, run.id, "create_email_draft");
    await runApprovedTools(repo, owner, run.id);
    const library = await repo.library(owner);
    assert.equal(library.notes.length, 1);
    assert.equal(library.drafts.length, 1);
    assert.equal(library.notes[0].entry.weekly_pulse, payload.preview?.pulse);
    assert.equal(library.drafts[0].status, "draft");
    assert.match(library.drafts[0].subject, /^Weekly Product Pulse \+ Customer Clarification — /);
    assert.deepEqual(await repo.library(stranger), { notes: [], drafts: [] });
  } finally { await database.close(); }
});

test("signed session cookies reject modifications", () => {
  const old = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = randomUUID();
  try {
    const { owner, setCookie } = startSession(new Request("https://app.example.org/"));
    const value = setCookie!.split(";")[0];
    const requestWithCookie = (cookie: string) => new Request("https://app.example.org/", { headers: { Cookie: cookie } });
    assert.equal(sessionOwner(requestWithCookie(value)), owner);
    assert.equal(sessionOwner(requestWithCookie(`${value.slice(0, -1)}${value.endsWith("0") ? "1" : "0"}`)), null);
    assert.match(setCookie!, /HttpOnly.*SameSite=Lax.*Secure/);
  } finally {
    if (old === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = old;
  }
});

test("same-origin check uses the actual Host when Next normalizes the request URL", () => {
  const request = (origin: string) => new Request("http://localhost:3417/api/runs", {
    headers: { Host: "127.0.0.1:3417", Origin: origin },
  });
  assert.doesNotThrow(() => requireSameOrigin(request("http://127.0.0.1:3417")));
  assert.throws(() => requireSameOrigin(request("http://127.0.0.1:3418")), /must come from the app/);
  assert.throws(() => requireSameOrigin(request("http://localhost:3417")), /must come from the app/);
});
