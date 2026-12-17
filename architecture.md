# Architecture — Grow Chatbot Review Intelligence

This document describes the Milestone 5 implementation for [PRD.md](PRD.md). A Next.js and TypeScript app uses Groq for analysis and drafting, a Hugging Face embedding model running in the Node.js process, and PostgreSQL with pgvector for retrieval, approvals, and saved outputs.

The prototype uses an in-app notes document and email drafts list. Both are backed by the database and can be inspected after approval. Google Docs and Gmail can be added as alternative destinations through the same tool interface.

## System flow

```mermaid
flowchart TD
    A[Upload reviews CSV] --> B[Validate and normalize reviews]
    B --> C[Classify reviews and identify recurring fee issue]
    C --> D[Generate weekly product pulse]
    C --> E[Retrieve matching official fee excerpts]
    E --> F[Generate sourced fee explainer]
    D --> G[Validate and save preview]
    F --> G
    G --> H{User approves this preview}
    H -->|Approved| I[Record approval and call MCP tools]
    I --> J[Append notes entry]
    I --> K[Save unsent email draft]
```

## Components

| Component | Responsibility |
| --- | --- |
| Next.js UI | Upload the CSV, display evidence and both outputs, capture approval, and show the result of each action. |
| Review analysis | Parse the CSV, validate dates, identify themes and recurring fee confusion, and resolve quotes against the original review rows. |
| Generation and validation | Request structured responses from Groq for the review analysis, weekly pulse, and fee explainer. Validate and render the outputs. |
| Official source corpus | Embed project-written summaries with `sentence-transformers/all-MiniLM-L6-v2`, retain their official URLs and verification metadata, and search pgvector for passages relevant to the selected fee. |
| Approval and MCP tools | Bind approval to a saved preview and execute the two permitted write actions. |
| PostgreSQL | Persist previews, approval timestamps, tool results, notes entries, and drafts across requests and refreshes. |

## Review analysis and retrieval

1. **Validate the CSV.** Require `date` and `review_text`. Accept `review_id`, `rating`, `source`, and `review_url` when supplied. Assign missing IDs, preserve original review text for quotes, and report invalid rows and the detected date range. Use the milestone’s recent 8–12-week window for the demo dataset. Remove exact duplicate reviews before ranking or counting evidence.
2. **Analyze the reviews.** Ask the LLM for structured theme assignments, a candidate fee issue with supporting review IDs, and three quote candidates. Assign one primary theme per review so counts are comparable, keep at most five themes, and rank the top three by count. The server computes counts and verifies any quote is an exact excerpt from its referenced row. Require supporting mentions from at least two distinct reviews for a fee to count as recurring in this prototype.
3. **Generate the internal pulse.** Give the model the ranked themes, relevant review evidence, and validated quotes. Render the analysis summary, one key observation, and three product ideas into a note of at most 250 words. Use the review dates to support any claim of a trend.
4. **Retrieve official fee context.** Embed the detected fee and misunderstanding with the same model used to index the corpus. Rank the most relevant chunks by cosine distance, applying known fee tags when available. Select one eligible match per canonical URL. If fewer than two verified official sources support the issue, show the reason and keep approval unavailable for that run.
5. **Generate the fee explainer.** Provide the review-derived issue as context about customer confusion and the retrieved excerpts as evidence for the fee facts. Generate up to six neutral bullets with a source ID for each factual bullet. Resolve links from the catalog and display `Last checked` using the earlier verification date of the two cited sources, so the date covers both references.

## API and data model

| Endpoint | Behavior |
| --- | --- |
| `POST /api/runs` | Accept the CSV, generate and validate both outputs, and return a run ID and preview or an actionable error. |
| `GET /api/runs/{id}` | Return the preview, approval state, and status and links for the two actions. |
| `POST /api/runs/{id}/approve` | Verify the session and preview version, record approval, and execute the two MCP tools. A repeated request returns existing results or resumes unfinished actions. |
| `POST /api/runs/{id}/retry` | Retry one failed or interrupted action for an already-approved run. |
| `GET /api/library` | List the current session’s approved notes entries and unsent drafts. |

| Stored record | Key fields |
| --- | --- |
| `review_runs` | Run ID, session owner, review date range, evidence references and excerpts, both outputs, preview version, and approval timestamp. |
| `notes_entries` | Document ID, run ID, date, `top_themes`, `weekly_pulse`, `identified_fee_issue`, `explanation_bullets`, and `source_links`. Multiple rows form the notes document. |
| `email_drafts` | Run ID, subject, body, creation time, and draft status. The body contains the pulse and fee explainer. |
| `tool_results` | Run ID, tool name, status, result ID, and a failure reason when applicable. |

## Approval and MCP execution

The UI sends approval for the preview version the user actually saw. The server verifies that the session owns the run, the submitted version matches, and both outputs passed validation. Regenerating content creates a new run that requires its own approval. The database stores the approval before either write tool can run.

For the coursework prototype, use the MCP TypeScript SDK to connect a client and tool server within the approval request using its in-memory development transport. Keep MCP tool access on the server. The approval handler calls the tools in code, and the LLM calls used for drafting have no write tools attached. [MCP TypeScript SDK transport reference](https://ts.sdk.modelcontextprotocol.io/v2/api/index/@modelcontextprotocol/client/#inmemorytransport)

| MCP tool | Result |
| --- | --- |
| `append_notes_entry(run_id)` | Loads the approved outputs, appends a new entry to the notes document, and returns its ID. |
| `create_email_draft(run_id)` | Loads the approved outputs and saves an unsent draft with the subject `Weekly Product Pulse + Customer Clarification — {date}`. Returns the draft ID. |

Each tool checks the recorded approval and reads the output from the database. Use a unique run ID per destination record and write the result and its success status in the same transaction. A repeat request returns the existing record, even if the first response was interrupted. The UI shows success or failure for each tool and offers retry for the unfinished action. The toolset contains no send operation.

## Deployment and demo verification

Deploy the Next.js app on Vercel with the Groq API key, database connection string, and session secret in server-side environment variables. Use the same Hugging Face embedding model and dimensions as the indexing job. The Node.js embedding runtime downloads public weights on first use and caches them where the process can write. Keep each run and its saved artifacts scoped to the reviewer’s session. Treat CSV text and source excerpts as data in prompts. [Next.js on Vercel](https://vercel.com/docs/frameworks/full-stack/nextjs) · [Vercel environment variables](https://vercel.com/docs/environment-variables)

- Upload the sample CSV and verify the theme counts, three quotes, recurring fee evidence, and two official citations.
- Check both output limits and confirm that the displayed source-check date is based on catalog records.
- Check that the notes document and draft list show no new records before approval. Approve, reload, and verify that both artifacts persist.
- Repeat approval and verify that it creates no duplicates. Exercise a single-action failure and confirm that retry completes only the unfinished action.
- Use the saved preview, notes entry, and draft for the PRD submission artifacts. The README should identify the approval screen and document how to reproduce the run.
