export type Evidence = {
  reviewId: string;
  date: string;
  excerpt: string;
  url: string | null;
};

export type FeeIssue = { label: string; misunderstanding: string; evidence: Evidence[] };
export type ReviewAnalysis = {
  start: string;
  end: string;
  count: number;
  duplicates: number;
  skipped: number;
  themes: { label: string; count: number }[];
  quotes: Evidence[];
  fee: FeeIssue | null;
};

export type Reference = {
  id: string;
  url: string;
  publisher: string;
  title: string;
  text: string;
  checkedOn: string;
};

export type Preview = {
  pulse: string;
  explainer: { text: string; sourceIds: string[] }[];
  references: Reference[];
  lastChecked: string;
};

export type RunPayload = { analysis: ReviewAnalysis; preview: Preview | null; blockedReason: string | null };
export const toolNames = ["append_notes_entry", "create_email_draft"] as const;
export type ToolName = typeof toolNames[number];
export type ToolResult = { tool: ToolName; status: "succeeded" | "failed"; resultId: string | null; reason: string | null };
export type Run = RunPayload & { id: string; version: string; createdAt: string; approvedAt: string | null; tools: ToolResult[] };

export class WorkflowError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(status: number, message: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
