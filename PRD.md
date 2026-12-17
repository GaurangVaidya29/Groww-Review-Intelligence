# Milestone 5 PRD — Grow Chatbot Review Intelligence

## Problem and objective

Product teams need a quick way to spot recurring issues in public customer reviews. Support teams need a consistent, factual explanation when multiple customers misunderstand the same fee. This workflow turns one recent review dataset into a weekly product pulse and a reusable support explanation, then records both after a human approves them.

**Primary users** are product team members who track feedback and prioritize improvements, and support team members who review and reuse the fee explanation. The prototype uses Grow Chatbot as the Milestone 4 product context.

## User workflow

1. Upload one CSV of public reviews from the last 8–12 weeks.
2. Review the themes, three customer quotes, and one recurring fee issue supported by the reviews.
3. Preview the weekly product pulse and the fee explainer with its official sources.
4. Approve the generated outputs. The workflow then appends an entry to a notes document and creates an unsent email draft.
5. View the result of each action so the document entry and draft can be verified.

## Requirements and acceptance criteria

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| R1 | Review input | Accept one CSV of public reviews covering the last 8–12 weeks. The analysis uses the uploaded reviews. |
| R2 | Review intelligence | Group reviews into at most five themes, identify the top three, and extract three verbatim quotes traceable to the CSV. Identify one recurring confusion or pain point about a fee or charge and show which reviews support the finding. |
| R3 | Weekly product pulse | Produce a structured internal note of at most 250 words. Include a summary of the top themes, the supporting user quotes, one key observation about what is going wrong or trending, and three action ideas for the product team. |
| R4 | Fee explainer | Address the same fee issue identified in R2. Explain it in at most six bullets with a neutral, facts-only tone, two official source links, and a `Last checked: YYYY-MM-DD` line reflecting the source check. |
| R5 | Approval gate | Show both outputs before requesting explicit approval. The document and draft actions run only after approval of those outputs. Without approval, the document and drafts are unchanged. |
| R6 | Document append | After approval, add one new dated entry to the notes document and preserve its existing entries. Include all fields listed below. |
| R7 | Email draft | After approval, create an unsent draft containing the weekly product pulse and the fee explanation as a reusable support snippet. Use the subject prefix `Weekly Product Pulse + Customer Clarification —`. |

### Document entry fields

- `date`
- `top_themes`
- `weekly_pulse`
- `identified_fee_issue`
- `explanation_bullets`
- `source_links`

## Proposed prototype design

- **Hosting and interface.** Build the app in Next.js and deploy it on Vercel for the submission link. The assignment leaves the framework and hosting provider open.
- **Review evidence.** Use the number of reviews assigned to each theme to rank themes. Track quote and fee-issue evidence by CSV row or review ID. If the dataset does not support a recurring fee issue, show an insufficient-evidence message and ask for a better sample.
- **Source grounding.** Retrieve relevant chunks from the pgvector index using the fee issue detected in the reviews. Run the public Hugging Face model `sentence-transformers/all-MiniLM-L6-v2` to embed the source chunks and the search query. Give the retrieved text and official citations to Groq to generate the explainer. Groq also handles review analysis and the weekly pulse.
- **Tool actions.** Implement the approval gate with a button and invoke the two actions after approval. The statement permits n8n, LLM function calling, or a simulated approval step. Google Docs and Gmail are example destinations. The demo needs a saved document entry and an unsent draft that can be inspected after approval.
- **Error handling.** Show which action succeeds or fails. If one succeeds and the other fails, allow the failed action to be retried without duplicating the successful result.

## Demo and submission checklist

- [ ] Share a working prototype link.
- [ ] Include a sample CSV of public reviews from the last 8–12 weeks.
- [ ] Include the weekly product pulse as Markdown, PDF, or a document.
- [ ] Include a notes or document snippet showing the appended entry.
- [ ] Include a screenshot or text of the created email draft.
- [ ] Include a source list of four to six URLs, with the two official fee references used in the explainer.
- [ ] Include a README that explains how to run the prototype, where MCP approval happens, and which fee issue the reviews surfaced.

For the demo, run the sample CSV, trace the selected fee back to the reviews, check the explanation against its two official sources, and verify that the document entry and draft appear only after approval.
