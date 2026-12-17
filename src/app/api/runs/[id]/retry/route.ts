import { runApprovedTools } from "@/lib/workflow/actions";
import { reviewRuns } from "@/lib/workflow/database";
import { reply, requestData, respond, validId } from "@/lib/workflow/http";
import { requireOwner, requireSameOrigin } from "@/lib/workflow/session";
import { WorkflowError } from "@/lib/workflow/types";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return respond(async () => {
    requireSameOrigin(request);
    const owner = requireOwner(request);
    const id = validId((await context.params).id);
    const { tool } = await requestData(request);
    if (tool !== "append_notes_entry" && tool !== "create_email_draft") throw new WorkflowError(400, "Choose a valid action to retry.");
    return reply(await runApprovedTools(reviewRuns, owner, id, tool));
  });
}
