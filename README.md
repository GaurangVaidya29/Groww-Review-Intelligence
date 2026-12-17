# Groww Review Intelligence

This repository includes the Next.js review workspace, official-document ingestion pipeline, pgvector retrieval, and approval-gated MCP tools for [implementation phases 1–8](implementation.md). Notes and unsent drafts are saved inside the app.

## Setup

1. Run `npm install` using Node.js 22.19 or later. On Windows PowerShell, use `npm.cmd` if the PowerShell wrapper is blocked.
2. Review the four Groww citations and project-written notes in [data/sources.json](data/sources.json). Each entry uses `id`, `url`, `publisher`, optional `fee_tags`, optional `checked_on`, and an optional `summary` with a `title` and `text`. A source with a summary is citation-only. Use `checked_on` only when the source has actually been reviewed. Add a URL without a summary only if you have permission to fetch and index the document text.
3. For PDFs, make Poppler’s `pdftotext` available on PATH or set `PDFTOTEXT_BIN` to its path. HTML and text extraction do not need Poppler.
4. Fill in the local `.env` copied from `.env.example`. Set `DATABASE_URL` to PostgreSQL with pgvector and add `GROQ_API_KEY` for analysis and generation. `GROQ_MODEL` defaults to `openai/gpt-oss-20b`. The embedding defaults are `EMBEDDING_MODEL=sentence-transformers/all-MiniLM-L6-v2` and `EMBEDDING_DIMENSIONS=384`. Transformers.js downloads the public model from Hugging Face on first use and runs it on the server CPU. The embedding step needs no Hugging Face API key. [Groq model](https://console.groq.com/docs/model/openai/gpt-oss-20b) · [Hugging Face model](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2)
5. Set `SESSION_SECRET` to a random string of at least 32 characters. You can generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep `.env` local. Apply the migrations with `npm run db:migrate`.

The four Groww pages are citation-only. Their original URLs are retained in the index metadata and their page text is not downloaded by ingestion. For sources without summaries, the scraper makes one request per listed URL, rejects redirects, and does not follow page links or download embedded assets.

## Run ingestion

| Command | Output |
| --- | --- |
| `npm run scrape` | Skips citation-only sources and saves any permitted document snapshots to `data/raw/snapshots.json`. |
| `npm run load` | Loads the project-written source notes and extracts any permitted snapshots into `data/processed/documents.json`. |
| `npm run chunk` | Writes section-aware overlapping chunks to `data/processed/chunks.json`. |
| `npm run embed` | Writes model vectors to `data/processed/embeddings.json` and reuses compatible cached vectors. |
| `npm run store` | Upserts the current source catalog to `source_chunks` and removes obsolete chunks from the Groww fee collection. |

For the four Groww summaries, `npm run load` then `npm run chunk` prepares the corpus locally. Run `npm run embed` to create the vectors without Groq or PostgreSQL credentials. After setting `DATABASE_URL` and applying migrations, run `npm run store` to index those vectors, or run all these stages with `npm run ingest`. The Hugging Face download is cached locally. Inference runs in the app process, so the summaries and search queries stay on that server during embedding.

## Run the review workspace

1. Run `npm run dev` and open the local app URL it prints.
2. Upload a public-reviews CSV with `date` and `review_text`. `review_url` is optional. The prototype uses up to 150 unique reviews within the last 12 weeks. It reports duplicates and invalid or out-of-window rows.
3. Review the themes, three traceable quotes, and the recurring fee issue. A verified preview shows the product pulse and fee explainer with two official source links. Expand **Context used in this explanation** to see the retrieved text behind a source. A fee without two relevant sources remains unavailable for approval.
4. Click **Approve and save** below the preview. The MCP tools append to Notes and create an unsent draft. Use the saved-record links or the Notes and Drafts tabs to inspect the results. In Drafts, you can copy or download the approved email. Retries save only the unfinished action.

Review excerpts are sent to Groq for analysis and generation. The fee issue shown in each run comes from that CSV. The current source catalog covers DP charges and mutual fund exit loads. For a deployment, set the same embedding model and dimensions for both indexing and the Next.js server.

## Verify locally

Run `npm run typecheck`, `npm test`, and `npm run build`. Tests use fixture model responses and embeddings to exercise real vector SQL, server-side approval, and the two MCP tools in embedded PostgreSQL. They do not require an API key or hosted database.
