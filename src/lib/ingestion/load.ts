import { execFile } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadBuffer } from "cheerio";
import type { Snapshot, Source } from "./sources.ts";

export type Section = { title: string; text: string; page: number | null };
export type LoadedDocument = { source: Source; fetchedAt: string | null; sections: Section[] };

function clean(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function htmlSections(bytes: Buffer): Section[] {
  const $ = loadBuffer(bytes);
  const pageTitle = clean($("title").first().text()) || "Document";
  $("nav, header, footer, aside, script, style, noscript, template, svg, form, [hidden], [aria-hidden='true'], [role='navigation'], [role='banner'], [role='contentinfo']").remove();
  const main = $("main, [role='main']").first();
  const article = $("article").first();
  const root = main.length ? main : article.length ? article : $("body");
  const sections: Section[] = [];
  let title = pageTitle;
  let paragraphs: string[] = [];
  const flush = () => {
    if (paragraphs.length) sections.push({ title, text: paragraphs.join("\n\n"), page: null });
    paragraphs = [];
  };
  root.find("h1,h2,h3,h4,h5,h6,p,li,tr,dt,dd").each((_, node) => {
    const element = $(node);
    if (element.parents("p,li,tr,dt,dd").length) return;
    const tag = node.tagName;
    const text = tag === "tr"
      ? element.children("th,td").map((_, cell) => clean($(cell).text())).get().join(" | ")
      : clean(element.text());
    if (!text) return;
    if (/^h[1-6]$/.test(tag)) {
      flush();
      title = text;
    } else {
      paragraphs.push(text);
    }
  });
  flush();
  if (sections.length) return sections;
  const fallback = root.clone();
  fallback.find("br").replaceWith("\n");
  const text = clean(fallback.text());
  return text ? [{ title: pageTitle, text, page: null }] : [];
}

async function pdfText(bytes: Buffer): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "groww-pdf-"));
  const path = join(directory, "source.pdf");
  try {
    await writeFile(path, bytes, { flag: "wx" });
    const { stdout } = await promisify(execFile)(process.env.PDFTOTEXT_BIN || "pdftotext",
      ["-layout", "-enc", "UTF-8", path, "-"],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 15 * 1024 * 1024, windowsHide: true });
    return stdout;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error("Install pdftotext or configure PDFTOTEXT_BIN.", { cause: error });
    }
    throw new Error("PDF text extraction failed. Check the file or supply a verified text excerpt.", { cause: error });
  } finally {
    await unlink(path).catch(() => undefined);
    await rmdir(directory).catch(() => undefined);
  }
}

export async function loadDocument(source: Source, snapshot?: Snapshot): Promise<LoadedDocument> {
  if (source.summary) {
    return { source, fetchedAt: null, sections: [{ ...source.summary, page: null }] };
  }
  if (!snapshot) throw new Error(`Missing snapshot for ${source.id}. Run scrape first.`);
  if (snapshot.sourceId !== source.id || snapshot.url !== source.url) {
    throw new Error(`The snapshot for ${source.id} does not match the current manifest URL. Run scrape again.`);
  }
  const bytes = Buffer.from(snapshot.bodyBase64, "base64");
  let sections: Section[];
  if (snapshot.contentType.startsWith("application/pdf")) {
    const pages = (await pdfText(bytes)).split("\f");
    sections = pages.map((text, index) => ({ title: `Page ${index + 1}`, page: index + 1, text: clean(text) }));
  } else if (snapshot.contentType.startsWith("text/plain")) {
    const charset = /charset\s*=\s*([\w-]+)/i.exec(snapshot.contentType)?.[1] ?? "utf-8";
    sections = [{ title: "Document", page: null, text: clean(new TextDecoder(charset).decode(bytes)) }];
  } else if (/^(text\/html|application\/xhtml\+xml)/.test(snapshot.contentType)) {
    sections = htmlSections(bytes);
  } else {
    throw new Error(`Unsupported snapshot type for ${source.id}.`);
  }
  sections = sections.filter((section) => section.text);
  if (!sections.length) throw new Error(`No usable text in ${source.id}. Scanned PDFs may need a verified transcription.`);
  return { source, fetchedAt: snapshot.fetchedAt, sections };
}
