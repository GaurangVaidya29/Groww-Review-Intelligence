import { reviewRuns } from "@/lib/workflow/database";
import { reply, respond, validId } from "@/lib/workflow/http";
import { requireOwner } from "@/lib/workflow/session";
import { WorkflowError } from "@/lib/workflow/types";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return respond(async () => {
    const run = await reviewRuns.read(requireOwner(request), validId((await context.params).id));
    if (!run) throw new WorkflowError(404, "This run is unavailable in this browser session.");
    return reply(run);
  });
}
