import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Repository } from "./repository.ts";
import { toolNames, WorkflowError, type ToolName } from "./types.ts";

export async function runApprovedTools(repository: Repository, owner: string, runId: string, only?: ToolName) {
  const run = await repository.read(owner, runId);
  if (!run?.approvedAt) throw new WorkflowError(403, "Approve this preview before saving it.");
  const pending = (only ? [only] : toolNames).filter((tool) => !run.tools.some((item) => item.tool === tool && item.status === "succeeded"));
  if (!pending.length) return run;

  const server = new McpServer({ name: "groww-approved-output-tools", version: "1.0.0" });
  const client = new Client({ name: "groww-approval-handler", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  for (const tool of toolNames) {
    server.registerTool(tool, {
      description: tool === "append_notes_entry" ? "Append the approved run to this session's notes" : "Create an unsent draft for the approved run",
      inputSchema: { run_id: z.string().uuid() },
    }, async ({ run_id }) => {
      if (run_id !== runId) return { isError: true, content: [{ type: "text", text: "Run mismatch." }] };
      return { content: [{ type: "text", text: await repository.execute(owner, runId, tool) }] };
    });
  }

  try {
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
    } catch {
      for (const tool of pending) await repository.fail(owner, runId, tool);
      return await repository.read(owner, runId);
    }
    for (const tool of pending) {
      try {
        const result = await client.callTool({ name: tool, arguments: { run_id: runId } });
        if (result.isError) await repository.fail(owner, runId, tool);
      } catch {
        await repository.fail(owner, runId, tool);
      }
    }
    return await repository.read(owner, runId);
  } finally {
    await Promise.allSettled([client.close(), server.close()]);
  }
}
