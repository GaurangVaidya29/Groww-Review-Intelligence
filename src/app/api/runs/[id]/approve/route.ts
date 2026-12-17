import { runApprovedTools } from "@/lib/workflow/actions";
import { reviewRuns } from "@/lib/workflow/database";
import { reply, requestData, respond, validId } from "@/lib/workflow/http";
import { requireOwner, requireSameOrigin } from "@/lib/workflow/session";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return respond(async () => {
    requireSameOrigin(request);
    const owner = requireOwner(request);
    const id = validId((await context.params).id);
    const { version } = await requestData(request);
    await reviewRuns.approve(owner, id, validId(version));
    return reply(await runApprovedTools(reviewRuns, owner, id));
  });
}
