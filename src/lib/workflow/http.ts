import { isId } from "./session.ts";
import { WorkflowError } from "./types.ts";

export function reply(data: unknown, status = 200, setCookie?: string): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", ...(setCookie ? { "Set-Cookie": setCookie } : {}) } });
}

export async function respond(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof WorkflowError) {
      const response = reply({ error: error.message }, error.status);
      if (error.retryAfterSeconds !== undefined) response.headers.set("Retry-After", String(error.retryAfterSeconds));
      return response;
    }
    if (error instanceof Error && "code" in error && error.code === "42P01") {
      return reply({ error: "The database tables are missing. Run npm run db:migrate." }, 503);
    }
    console.error("Review workflow failed:", error instanceof Error ? error.name : "Unknown error");
    return reply({ error: "The workflow could not finish. Check the service configuration and try again." }, 500);
  }
}

export function validId(value: unknown): string {
  if (!isId(value)) throw new WorkflowError(400, "Invalid run or preview ID.");
  return value;
}

export async function requestData(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new WorkflowError(400, "Expected a JSON object.");
  }
}
