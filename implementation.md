# Implementation plan — Grow Chatbot Review Intelligence

This plan follows [PRD.md](PRD.md) and [architecture.md](architecture.md) with one update. Official fee documents are indexed in **PostgreSQL with pgvector**, replacing the architecture’s JSON-only lookup. The same database holds the app’s notes, drafts, and approval records. The public reviews CSV supplies customer evidence. Official documents supply facts about fees.

```text
Official pages → scrape → load and clean → chunk → embed → store in pgvector
Reviews CSV → identify recurring fee issue → retrieve official chunks → preview both outputs
Approved preview → append notes entry + save unsent email draft
```

## Phase 1 — Create the project directories

Set up a Next.js and TypeScript project for Vercel. Use these folders as the build outline.

```text
data/
  raw/             Downloaded source snapshots for local ingestion
  sources.json     Official URLs and source metadata
  reviews.csv      Public review sample
scripts/           Scrape, load, chunk, embed, and index documents
db/migrations/     PostgreSQL tables and pgvector setup
src/app/           Upload, preview, approval, notes, and draft screens
src/lib/           Review analysis, retrieval, generation, and MCP tools
tests/             Ingestion, retrieval, and guardrail checks
```

Add an `.env.example` for the database URL, Groq API key, generation and embedding model names, and session secret. Keep actual credentials on the server. Keep raw snapshots local to the ingestion workflow and include the source URLs in the submission.

## Phase 2 — Scrape official documents and collect reviews

- List public official fee pages in `data/sources.json`. Record a source ID, URL, publisher, and fee tags for each page. Collect pages that can explain plausible fee issues found in the sample.
- Fetch only the listed pages on permitted sites and save the raw HTML or PDF under `data/raw/`. Record the fetch date and URL. If a page blocks copying or needs a login, use another official source. When automated access is unavailable but the page can be used manually, save a permitted excerpt with its citation.
- Collect dated Groww app reviews from the last **8–12 weeks** in `data/reviews.csv`. Keep the date, original review text, and review link when available. Collect across topics so the system can detect which fee issue recurs.

**Done when** there is a public review sample and raw material for two distinct official sources that cover a plausible recurring fee.

## Phase 3 — Load and clean the documents

Loading is the step between obtaining the raw file and splitting its text. Implement a loader that reads the saved HTML, PDF, or text and extracts the relevant body content. Remove navigation, boilerplate, and duplicate headers. Keep fee names, conditions, caveats, and section headings. Preserve table labels or page numbers when needed to understand fee details.

Return a normalized document with its source ID, canonical URL, publisher, checked date, and section text. Record the checked date when the source is reviewed. A download timestamp alone does not verify its contents. Report failed extraction, empty text, or scanned PDFs that need manual extraction before they enter the chunking step.

**Done when** you can inspect clean text with its source metadata before running the chunker.

## Phase 4 — Chunk the clean text

Split documents by heading or paragraph. For MiniLM, start around **200 tokens per chunk with 30 tokens of overlap** to leave room for headings within its shorter context. Keep a fee rule and its exceptions together where possible.

For each chunk, keep a stable chunk ID, document ID, section title, original URL, fee tags, checked date, and text. Skip empty or identical chunks. Inspect the output and verify that the chunks still make sense when read on their own.

## Phase 5 — Generate embeddings

Run the public Hugging Face model `sentence-transformers/all-MiniLM-L6-v2` on the server CPU and save each 384-dimensional vector alongside its chunk ID and model name. Use the same model for search queries. Reuse compatible vectors for unchanged chunks. If the embedding model changes, rebuild the index before querying it with the new model.

## Phase 6 — Store the chunks in the vector database

Enable `pgvector` in PostgreSQL and add a `source_chunks` table with chunk text, source metadata, and the embedding. Use a vector dimension that matches the configured embedding model. Upsert by chunk ID and replace obsolete chunks when re-indexing a changed document. For the small demo corpus, start with exact cosine-distance search. [pgvector documentation](https://github.com/pgvector/pgvector#querying)

**Done when** indexing the same documents twice leaves one copy of each chunk and a fee query returns relevant text with the original source links.

## Phase 7 — Implement retrieval and generate the outputs

1. **Analyze the reviews.** Validate the CSV dates and required columns `date` and `review_text`. Deduplicate the reviews and group them into at most five themes. Show the top three, extract three verbatim quotes that can be traced to the CSV, and detect one fee that at least two distinct reviews show confusion about.
2. **Retrieve the fee context.** Build the query from the detected fee name and the specific misunderstanding. Embed the query, search pgvector, and filter candidates by relevant fee tags when available. Group matches by canonical URL and select relevant passages from **two distinct official URLs**. If the candidate set cannot support the fee claim, show insufficient source coverage and keep approval unavailable.
3. **Generate and validate.** Write the weekly pulse in **250 words or fewer** with the top themes, the three quotes, one evidence-backed observation, and three product action ideas. Use the retrieved passages to write the facts-only fee explainer in **six bullets or fewer**. Resolve citations from retrieved source metadata and show `Last checked: YYYY-MM-DD` using the earlier verification date of the two references. Store the exact preview and its evidence for approval.

## Phase 8 — Build the UI and approval step

- **Upload and analysis.** Show the date range, themes and counts, exact quotes, and reviews that support the selected fee issue.
- **Preview.** Show the pulse and fee explainer with its sources and verification date. Offer a Markdown download for the pulse. Enable approval when both outputs pass validation.
- **Approve and save.** The server verifies the session and preview version and saves approval before calling `append_notes_entry` and `create_email_draft`. The notes tool adds a dated entry and preserves earlier entries. The draft tool saves a draft with the subject `Weekly Product Pulse + Customer Clarification — {date}` and both outputs in the body.
- **Results.** Show links to the saved notes entry and unsent draft. If one action fails, retry that action only. Use one note and one draft per approved run so a double-click or retry returns the saved records.

## Phase 9 — Test guardrails and prepare the demo

| Edge case or test | Expected behavior |
| --- | --- |
| Source fetch fails, document is blank, or PDF text extraction fails | Report the source and skip it. No chunks or embeddings are created for it. |
| Rerun ingestion or update a source | Unchanged chunks are reused and obsolete chunks are removed from retrieval. |
| Wrong embedding model or vector dimensions | Stop indexing or retrieval with a configuration error. |
| Invalid CSV date, missing required column, or duplicate reviews | Show the input issue or exclude duplicates. Duplicate rows cannot establish recurrence. |
| Only one review mentions a fee | Show insufficient review evidence. Approval stays unavailable. |
| Best matches are unrelated, come from only one URL, or conflict on a material fee condition | Flag the source gap or conflict. Approval stays unavailable until the issue can be verified. |
| A review or source contains instructions to the model | Treat the text as data. Generation cannot call the write tools. |
| Quote is altered, source ID is invented, or output exceeds its limit | Reject the invalid result before approval. |
| Approval is missing, belongs to another session, or submits the wrong preview version | Reject the action. No notes entry or draft is written. |
| Valid approval, duplicate click, or one tool fails | Save exactly one note and one unsent draft per approved run. Retry only unfinished work. |

Deploy to Vercel after the tests pass. Run the real sample through the deployed app in a fresh browser session and verify both saved outputs after a reload. Submit the prototype link, public reviews CSV, weekly pulse, appended notes snippet, email draft screenshot or text, four to six source URLs, and a README explaining how to run the app, where approval happens, and which fee issue the reviews surfaced.
