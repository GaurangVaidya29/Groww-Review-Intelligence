import { reviewRuns } from "@/lib/workflow/database";
import { reply, respond } from "@/lib/workflow/http";
import { sessionOwner } from "@/lib/workflow/session";

export async function GET(request: Request) {
  return respond(async () => {
    const owner = sessionOwner(request);
    return reply(owner ? await reviewRuns.library(owner) : { notes: [], drafts: [] });
  });
}
