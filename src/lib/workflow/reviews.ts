import { parse } from "csv-parse/sync";
import { z } from "zod";
import { WorkflowError, type Evidence, type ReviewAnalysis } from "./types.ts";

type Review = { id: string; date: string; text: string; url: string | null };
const day = 86_400_000;
export const maxUploadBytes = 512 * 1024;

function reviewUrl(value?: string): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function readReviews(csv: string, now = new Date()) {
  if (Buffer.byteLength(csv) > maxUploadBytes) throw new WorkflowError(413, "Use a CSV no larger than 512 KB.");
  let records: string[][];
  try {
    records = parse(csv, { bom: true, skip_empty_lines: true, max_record_size: 20_000 });
  } catch {
    throw new WorkflowError(400, "The CSV could not be read. Check its column counts and wrap text containing commas or line breaks in quotes.");
  }
  const [header, ...rows] = records;
  const names = header?.map((name) => name.trim().toLowerCase()) ?? [];
  const dateIndex = names.indexOf("date");
  const textIndex = names.indexOf("review_text");
  if (dateIndex < 0 || textIndex < 0 || new Set(names).size !== names.length) {
    throw new WorkflowError(400, "The CSV needs unique column names including date and review_text.");
  }
  const urlIndex = names.indexOf("review_url");
  const today = now.toISOString().slice(0, 10);
  const earliest = new Date(Date.parse(today) - 84 * day).toISOString().slice(0, 10);
  const unique = new Set<string>();
  const reviews: Review[] = [];
  let skipped = 0;
  let duplicates = 0;
  for (const [index, row] of rows.entries()) {
    const date = row[dateIndex]?.trim();
    const text = row[textIndex];
    const parsed = new Date(date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) ||
        parsed.toISOString().slice(0, 10) !== date || date < earliest || date > today || !text.trim()) {
      skipped++;
      continue;
    }
    const key = text.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
    if (unique.has(key)) {
      duplicates++;
      continue;
    }
    unique.add(key);
    reviews.push({ id: `R${index + 1}`, date, text, url: reviewUrl(row[urlIndex]) });
  }
  if (reviews.length < 3) {
    throw new WorkflowError(400, `Include at least three unique, non-empty reviews dated between ${earliest} and ${today}.`);
  }
  if (reviews.length > 150 || reviews.reduce((total, review) => total + review.text.length, 0) > 45_000) {
    throw new WorkflowError(400, "Use a smaller recent sample with at most 150 unique reviews and 45,000 review characters.");
  }
  const dates = reviews.map(({ date }) => date).sort();
  return { reviews, start: dates[0], end: dates[dates.length - 1], skipped, duplicates };
}

const excerpt = z.object({ reviewId: z.string(), excerpt: z.string().min(5).max(220) });
export const analysisSchema = z.object({
  assignments: z.array(z.object({ reviewId: z.string(), theme: z.string().trim().min(1).max(60) })).min(3),
  quotes: z.array(excerpt).length(3),
  fee: z.object({
    label: z.string().trim().min(3).max(80),
    misunderstanding: z.string().trim().min(5).max(280),
    evidence: z.array(excerpt).max(8),
  }).nullable(),
});

export function validateAnalysis(input: ReturnType<typeof readReviews>, model: z.infer<typeof analysisSchema>): ReviewAnalysis {
  const index = new Map(input.reviews.map((review) => [review.id, review]));
  const assigned = new Set<string>();
  const counts = new Map<string, { label: string; count: number }>();
  const invalid = () => new WorkflowError(502, "The model returned unverifiable review evidence. Try analysis again.");
  for (const { reviewId, theme } of model.assignments) {
    if (!index.has(reviewId) || assigned.has(reviewId)) throw invalid();
    assigned.add(reviewId);
    const label = theme.replace(/\s+/gu, " ");
    const key = label.toLowerCase();
    const existing = counts.get(key);
    if (existing) existing.count++;
    else counts.set(key, { label, count: 1 });
  }
  if (assigned.size !== index.size || counts.size > 5) throw invalid();
  const resolve = (entries: z.infer<typeof excerpt>[]): Evidence[] => {
    const used = new Set<string>();
    return entries.map(({ reviewId, excerpt }) => {
      const row = index.get(reviewId);
      if (!row || !excerpt.trim() || !row.text.includes(excerpt) || used.has(reviewId)) throw invalid();
      used.add(reviewId);
      return { reviewId, excerpt, date: row.date, url: row.url };
    });
  };
  const quotes = resolve(model.quotes);
  const fee = model.fee && model.fee.evidence.length >= 2
    ? { ...model.fee, evidence: resolve(model.fee.evidence) }
    : null;
  return { start: input.start, end: input.end, count: input.reviews.length, duplicates: input.duplicates,
    skipped: input.skipped, themes: [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)), quotes, fee };
}
