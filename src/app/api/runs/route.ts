import { reviewRuns, sql } from "@/lib/workflow/database";
import { buildRun, configuredModel } from "@/lib/workflow/generate";
import { reply, respond } from "@/lib/workflow/http";
import { retrieveFee } from "@/lib/workflow/retrieval";
import { maxUploadBytes, readReviews } from "@/lib/workflow/reviews";
import { requireSameOrigin, startSession } from "@/lib/workflow/session";
import { WorkflowError } from "@/lib/workflow/types";
import { configuredEmbedder } from "@/lib/ingestion/embed";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(request: Request) {
  return respond(async () => {
    requireSameOrigin(request);
    if (Number(request.headers.get("content-length")) > maxUploadBytes + 16_384) throw new WorkflowError(413, "Use a CSV no larger than 512 KB.");
    const form = await request.formData().catch(() => null);
    const file = form?.get("reviews");
    if (!(file instanceof File) || !/\.csv$/i.test(file.name)) throw new WorkflowError(400, "Choose a CSV file containing public reviews.");
    if (file.size > maxUploadBytes) throw new WorkflowError(413, "Use a CSV no larger than 512 KB.");
    const input = readReviews(await file.text());
    const session = startSession(request);
    const model = configuredModel();
    await sql("SELECT id FROM review_runs LIMIT 0");
    const payload = await buildRun(input, model, async (issue) => {
      const { rows } = await sql("SELECT 1 FROM source_chunks WHERE checked_on IS NOT NULL LIMIT 1");
      if (!rows.length) return [];
      let embedder: ReturnType<typeof configuredEmbedder>;
      try { embedder = configuredEmbedder(); } catch { throw new WorkflowError(503, "Check the Hugging Face embedding model ID and dimensions in .env."); }
      try { return await retrieveFee(issue, sql, embedder); } catch (error) {
        if (error instanceof WorkflowError || (error instanceof Error && "code" in error)) throw error;
        throw new WorkflowError(502, "Could not generate the local Hugging Face search embedding. Check model availability and try again.");
      }
    });
    return reply(await reviewRuns.save(session.owner, payload), 201, session.setCookie);
  });
}
