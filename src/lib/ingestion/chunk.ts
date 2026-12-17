import { createHash } from "node:crypto";
import { Tiktoken } from "js-tiktoken/lite";
import ranks from "js-tiktoken/ranks/cl100k_base";
import type { LoadedDocument } from "./load.ts";
import type { Source } from "./sources.ts";

export type Chunk = {
  id: string;
  source: Source;
  section: string;
  page: number | null;
  text: string;
  tokenCount: number;
  textHash: string;
};

const tokenizer = new Tiktoken(ranks);
const size = (text: string) => tokenizer.encode(text, [], []).length;

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function embeddingText(chunk: Pick<Chunk, "section" | "text">): string {
  return `${chunk.section}\n${chunk.text}`;
}

function furthestFit(low: number, high: number, fits: (length: number) => boolean): number {
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

function textWindows(text: string, maxTokens: number, overlapTokens: number): string[] {
  if (size(text) <= maxTokens) return [text];
  const characters = Array.from(text);
  const windows: string[] = [];
  let start = 0;
  let previousEnd = 0;
  while (start < characters.length) {
    // Bound the search on long pages before checking exact token counts.
    const candidateLimit = Math.min(characters.length - start, maxTokens * 128);
    const length = furthestFit(0, candidateLimit, (len) => size(characters.slice(start, start + len).join("")) <= maxTokens);
    if (length === 0) throw new Error("The chunk token limit is too small for the source text.");
    let end = start + length;
    if (end < characters.length) {
      const latestBoundary = Math.max(previousEnd + 1, start + Math.floor(length * 0.7));
      for (let boundary = end; boundary >= latestBoundary; boundary--) {
        if (characters[boundary - 1] === "\n" && characters[boundary - 2] === "\n") {
          end = boundary;
          break;
        }
      }
      if (end === start + length) {
        for (let boundary = end; boundary >= latestBoundary; boundary--) {
          if (/\s/u.test(characters[boundary - 1])) {
            end = boundary;
            break;
          }
        }
      }
    }
    const window = characters.slice(start, end).join("").trim();
    if (window) windows.push(window);
    if (end >= characters.length) break;
    const overlap = overlapTokens > 0
      ? furthestFit(0, end - start - 1, (len) => size(characters.slice(end - len, end).join("")) <= overlapTokens)
      : 0;
    previousEnd = end;
    start = end - overlap;
  }
  return windows;
}

export function chunkDocuments(documents: LoadedDocument[], maxTokens = 400, overlapTokens = 50): Chunk[] {
  if (!Number.isInteger(maxTokens) || !Number.isInteger(overlapTokens) || maxTokens < 1 || overlapTokens < 0 || overlapTokens >= maxTokens) {
    throw new Error("Chunk limits must be positive integers with overlap smaller than the limit.");
  }
  return documents.flatMap(({ source, sections }) => {
    const seen = new Set<string>();
    return sections.flatMap((section) => textWindows(section.text, maxTokens, overlapTokens).flatMap((text) => {
      if (!text || seen.has(text)) return [];
      seen.add(text);
      const textHash = hash(embeddingText({ section: section.title, text }));
      return [{
        id: hash(`${source.id}\0${textHash}`),
        source,
        section: section.title,
        page: section.page,
        text,
        tokenCount: size(text),
        textHash,
      }];
    }));
  });
}
