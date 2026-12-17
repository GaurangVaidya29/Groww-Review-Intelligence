import { randomUUID } from "node:crypto";
import { WorkflowError, type Run, type RunPayload, type ToolName, type ToolResult } from "./types.ts";

export type Sql = <Row extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
export type Transaction = <T>(work: (query: Sql) => Promise<T>) => Promise<T>;

type RunRow = { id: string; version: string; payload: RunPayload; createdAt: string; approvedAt: string | null };
const fields = `id, preview_version AS version, payload, created_at::text AS "createdAt", approved_at::text AS "approvedAt"`;

export function repository(query: Sql, transaction: Transaction) {
  async function read(owner: string, id: string): Promise<Run | null> {
    const { rows: [run] } = await query<RunRow>(`SELECT ${fields} FROM review_runs WHERE id=$1 AND owner=$2`, [id, owner]);
    if (!run) return null;
    const { rows: tools } = await query<ToolResult>(
      `SELECT tool_name AS tool, status, result_id AS "resultId", reason FROM tool_results WHERE run_id=$1`, [id]);
    return { ...run.payload, id: run.id, version: run.version, createdAt: new Date(run.createdAt).toISOString(),
      approvedAt: run.approvedAt ? new Date(run.approvedAt).toISOString() : null, tools };
  }

  async function save(owner: string, payload: RunPayload): Promise<Run> {
    const id = randomUUID();
    const version = randomUUID();
    const { rows: [run] } = await query<RunRow>(`INSERT INTO review_runs (id,owner,preview_version,payload)
      VALUES ($1,$2,$3,$4::jsonb) RETURNING ${fields}`, [id, owner, version, JSON.stringify(payload)]);
    return { ...payload, id, version, createdAt: new Date(run.createdAt).toISOString(), approvedAt: null, tools: [] };
  }

  async function approve(owner: string, id: string, version: string): Promise<void> {
    const { rows } = await query(`UPDATE review_runs SET approved_at=COALESCE(approved_at,now())
      WHERE id=$1 AND owner=$2 AND preview_version=$3 AND payload->'preview'<>'null'::jsonb RETURNING id`, [id, owner, version]);
    if (rows.length) return;
    if (!await read(owner, id)) throw new WorkflowError(404, "This run is unavailable in this browser session.");
    throw new WorkflowError(409, "This preview changed or is not ready for approval. Reload the run.");
  }

  async function execute(owner: string, id: string, tool: ToolName): Promise<string> {
    return transaction(async (tx) => {
      const { rows: [row] } = await tx<RunRow>(`SELECT ${fields} FROM review_runs
        WHERE id=$1 AND owner=$2 AND approved_at IS NOT NULL FOR UPDATE`, [id, owner]);
      if (!row?.payload.preview || !row.payload.analysis.fee || !row.approvedAt) {
        throw new WorkflowError(403, "This run has not been approved in this session.");
      }
      const { preview, analysis } = row.payload;
      const date = new Date(row.approvedAt).toISOString().slice(0, 10);
      const links = preview.references.map(({ url }) => url);
      let resultId: string = randomUUID();
      if (tool === "append_notes_entry") {
        const entry = { date, top_themes: analysis.themes.slice(0, 3).map(({ label }) => label), weekly_pulse: preview.pulse,
          identified_fee_issue: analysis.fee?.label, explanation_bullets: preview.explainer.map(({ text }) => text), source_links: links };
        const { rows: [note] } = await tx<{ id: string }>(`INSERT INTO notes_entries (id, run_id, entry_date, entry)
          VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT (run_id) DO UPDATE SET run_id=EXCLUDED.run_id RETURNING id`,
        [resultId, id, date, JSON.stringify(entry)]);
        resultId = note.id;
      } else {
        const subject = `Weekly Product Pulse + Customer Clarification — ${date}`;
        const body = [preview.pulse, "", `## Customer clarification — ${analysis.fee?.label}`,
          ...preview.explainer.map(({ text }) => `- ${text}`), `Last checked: ${preview.lastChecked}`, ...links].join("\n");
        const { rows: [draft] } = await tx<{ id: string }>(`INSERT INTO email_drafts (id,run_id,subject,body)
          VALUES ($1,$2,$3,$4) ON CONFLICT (run_id) DO UPDATE SET run_id=EXCLUDED.run_id RETURNING id`, [resultId, id, subject, body]);
        resultId = draft.id;
      }
      await tx(`INSERT INTO tool_results (run_id,tool_name,status,result_id) VALUES ($1,$2,'succeeded',$3)
        ON CONFLICT (run_id,tool_name) DO UPDATE SET status='succeeded',result_id=EXCLUDED.result_id,reason=NULL`, [id, tool, resultId]);
      return resultId;
    });
  }

  async function fail(owner: string, id: string, tool: ToolName) {
    await query(`INSERT INTO tool_results (run_id,tool_name,status,reason)
      SELECT id,$3,'failed',$4 FROM review_runs WHERE id=$1 AND owner=$2 AND approved_at IS NOT NULL
      ON CONFLICT (run_id,tool_name) DO UPDATE SET status='failed',reason=EXCLUDED.reason
      WHERE tool_results.status<>'succeeded'`, [id, owner, tool, "The save could not be completed. Retry this action."]);
  }

  async function library(owner: string) {
    const [notes, drafts] = await Promise.all([
      query<{ id: string; runId: string; date: string; entry: { top_themes: string[]; weekly_pulse: string; identified_fee_issue: string; explanation_bullets: string[]; source_links: string[] } }>(
        `SELECT n.id,n.run_id AS "runId",n.entry_date::text AS date,n.entry FROM notes_entries n JOIN review_runs r ON r.id=n.run_id
        WHERE r.owner=$1 ORDER BY n.created_at DESC, n.id`, [owner]),
      query<{ id: string; runId: string; subject: string; body: string; status: "draft" }>(
        `SELECT d.id,d.run_id AS "runId",d.subject,d.body,d.status FROM email_drafts d JOIN review_runs r ON r.id=d.run_id
        WHERE r.owner=$1 ORDER BY d.created_at DESC, d.id`, [owner]),
    ]);
    return { notes: notes.rows, drafts: drafts.rows };
  }

  return { read, save, approve, execute, fail, library };
}

export type Repository = ReturnType<typeof repository>;
export type Library = Awaited<ReturnType<Repository["library"]>>;
