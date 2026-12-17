"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Library } from "@/lib/workflow/repository";
import type { Evidence, Preview, Run, ToolName } from "@/lib/workflow/types";

type View = "review" | "notes" | "drafts";
const toolLabels: Record<ToolName, { name: string; view: View }> = {
  append_notes_entry: { name: "Notes entry", view: "notes" },
  create_email_draft: { name: "Email draft", view: "drafts" },
};

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "The request could not be completed. Try again.");
  return result as T;
}

function EvidenceQuote({ item }: { item: Evidence }) {
  return <blockquote className="quote"><p>“{item.excerpt}”</p><footer>
    {item.url ? <a href={item.url} target="_blank" rel="noreferrer">{item.reviewId}</a> : item.reviewId} <span aria-hidden="true">·</span> {item.date}
  </footer></blockquote>;
}

function TextPreview({ text }: { text: string }) {
  return <div className="prose">{text.split("\n").filter(Boolean).map((line, i) => {
    if (line.startsWith("## ")) return <h3 key={i}>{line.slice(3)}</h3>;
    if (line.startsWith("# ")) return null;
    if (line.startsWith("- ")) return <p className="bullet" key={i}>{line.slice(2)}</p>;
    return <p key={i}>{line}</p>;
  })}</div>;
}

function saveText(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FeePreview({ preview, issue }: { preview: Preview; issue?: string }) {
  const references = new Map(preview.references.map((source, index) => [source.id, { source, number: index + 1 }]));

  return <section className="card" aria-labelledby="fee-explanation-heading">
    <h2 id="fee-explanation-heading">Fee explanation</h2>
    {issue && <p className="subtle">{issue}</p>}
    <ul className="explainer">{preview.explainer.map((bullet, index) => <li key={index}>
      {bullet.text}<span className="citations">{bullet.sourceIds.map((id) => {
        const citation = references.get(id);
        return citation && <a key={id} href={citation.source.url} target="_blank" rel="noreferrer"
          aria-label={`Source ${citation.number}: ${citation.source.title}`}>{citation.number}</a>;
      })}</span>
    </li>)}</ul>
    <div className="sources">
      <h3>Official sources</h3>
      <ol>{preview.references.map((source) => <li key={source.id}>
        <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a> <small>· {source.publisher}</small>
        <details className="source-context"><summary>Context used in this explanation</summary><p>{source.text}</p></details>
      </li>)}</ol>
      <p className="subtle">Last checked: {preview.lastChecked}</p>
    </div>
  </section>;
}

function DraftActions({ subject, body }: { subject: string; body: string }) {
  const [message, setMessage] = useState("");
  const draft = `Subject: ${subject}\n\n${body}`;

  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(draft);
      setMessage("Draft copied.");
    } catch {
      setMessage("Clipboard unavailable. Download the draft instead.");
    }
  }

  return <div>
    <div className="button-group">
      <button className="secondary" onClick={() => void copyDraft()}>Copy draft</button>
      <button className="secondary" onClick={() => saveText(draft, "customer-clarification-draft.md")}>Download draft</button>
    </div>
    {message && <p className="subtle" role="status">{message}</p>}
  </div>;
}

export function Workspace({ view, runId, entryId, missingSettings }: { view: View; runId?: string; entryId?: string; missingSettings: string[] }) {
  const input = useRef<HTMLInputElement>(null);
  const findings = useRef<HTMLElement>(null);
  const focusNewRun = useRef<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(runId || view !== "review"));
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const setupRequired = missingSettings.length > 0;

  useEffect(() => {
    let mounted = true;
    const task = view !== "review"
      ? request<Library>("/api/library").then((result) => { if (mounted) setLibrary(result); })
      : runId ? request<Run>(`/api/runs/${encodeURIComponent(runId)}`).then((result) => { if (mounted) setRun(result); }) : null;
    task?.catch((err: Error) => { if (mounted) setError(err.message); }).finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [view, runId]);

  const activeRunId = run?.id;
  useEffect(() => {
    if (activeRunId && focusNewRun.current === activeRunId) {
      findings.current?.focus();
      focusNewRun.current = null;
    }
  }, [activeRunId]);

  useEffect(() => {
    if (entryId && library) document.getElementById(`saved-${entryId}`)?.focus();
  }, [entryId, library]);

  function selectFile(selected?: File) {
    if (!selected) return;
    setError(null);
    if (!selected.name.toLowerCase().endsWith(".csv") || selected.size > 512 * 1024) {
      setFile(null);
      setError("Choose a CSV file no larger than 512 KB.");
      return;
    }
    setFile(selected);
  }

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || busy || loading || setupRequired) return;
    setError(null);
    setRun(null);
    window.history.replaceState(null, "", "/");
    setBusy("Analyzing reviews and looking up fee sources…");
    try {
      const form = new FormData();
      form.append("reviews", file);
      const next = await request<Run>("/api/runs", { method: "POST", body: form });
      focusNewRun.current = next.id;
      setRun(next);
      window.history.replaceState(null, "", `/?run=${next.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not analyze the CSV.");
    } finally { setBusy(null); }
  }

  async function act(tool?: ToolName) {
    if (!run || busy) return;
    setError(null);
    setBusy(tool ? `Saving ${toolLabels[tool].name.toLowerCase()}…` : "Saving the approved preview…");
    try {
      setRun(await request<Run>(`/api/runs/${run.id}/${tool ? "retry" : "approve"}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tool ? { tool } : { version: run.version }),
      }));
    } catch (err) {
      try { setRun(await request<Run>(`/api/runs/${run.id}`)); } catch { /* Keep the current preview available. */ }
      setError(err instanceof Error ? err.message : "Could not save the approved preview.");
    } finally { setBusy(null); }
  }

  const currentId = run?.id ?? runId;
  const query = currentId ? `run=${encodeURIComponent(currentId)}&` : "";
  const reviewLink = currentId ? `/?run=${encodeURIComponent(currentId)}` : "/";
  const title = view === "notes" ? "Product notes" : view === "drafts" ? "Email drafts" : "Review intelligence";
  return <>
    <header className="topbar"><div className="shell topbar-inner">
      <a className="brand" href={reviewLink}><span className="brand-icon" aria-hidden="true"><i/><i/><i/></span>Groww review lab</a>
      <nav aria-label="Workspace">
        <a href={reviewLink} aria-current={view === "review" ? "page" : undefined}>Review</a>
        <a href={`/?${query}view=notes`} aria-current={view === "notes" ? "page" : undefined}>Notes</a>
        <a href={`/?${query}view=drafts`} aria-current={view === "drafts" ? "page" : undefined}>Drafts</a>
      </nav>
    </div></header>
    <main className="shell main">
      <div className="hero"><h1>{title}</h1><p>{view === "notes" ? "Weekly updates saved after approval." : view === "drafts" ? "Approved customer clarifications, ready to review." : "Turn recent customer feedback into a product update and a sourced fee explanation."}</p></div>
      {view === "review" && setupRequired && <section className="notice warning setup" id="setup-check" aria-labelledby="setup-heading">
        <h2 id="setup-heading">Connect the app to analyze reviews</h2>
        <p>Set these in <code>.env</code>: {missingSettings.map((setting, i) => <span key={setting}>{i > 0 && ", "}<code>{setting}</code></span>)}.</p>
        <p>Run <code>npm run db:migrate</code> and <code>npm run store</code>, then restart the app.</p>
      </section>}
      {view === "review" && <div className="upload-grid">
        <section className="card" aria-labelledby="upload-title">
          <h2 id="upload-title">Upload public reviews</h2>
          <form onSubmit={upload}>
            <input ref={input} aria-label="CSV file" type="file" accept=".csv,text/csv" hidden onChange={(event) => {
              selectFile(event.currentTarget.files?.[0]); event.currentTarget.value = "";
            }}/>
            <button type="button" className={`drop-zone${dragging ? " dragging" : ""}`} disabled={Boolean(busy)}
              onClick={() => input.current?.click()} onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
              onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); if (!busy) selectFile(event.dataTransfer.files[0]); }}>
              <span className="upload-arrow" aria-hidden="true">↑</span><span><strong>{file ? file.name : "Choose a CSV or drop it here"}</strong>
              <small>{file ? `${Math.ceil(file.size / 1024)} KB · Select to replace` : "CSV up to 512 KB"}</small></span>
            </button>
            <button className="primary" disabled={!file || Boolean(busy) || loading || setupRequired}
              aria-describedby={setupRequired ? "setup-check" : undefined}>Analyze reviews</button>
          </form>
        </section>
        <aside className="card format"><h2>CSV format</h2><p>Use public reviews from the last 8–12 weeks.</p><dl>
          <div><dt><code>date</code></dt><dd>YYYY-MM-DD</dd></div>
          <div><dt><code>review_text</code></dt><dd>Original review wording</dd></div>
          <div><dt><code>review_url</code></dt><dd>Optional public link</dd></div>
        </dl></aside>
      </div>}
      {loading && <p className="notice" role="status">Loading workspace…</p>}
      {busy && <p className="notice" role="status" aria-live="polite">{busy}</p>}
      {error && <p className="notice error" role="alert">{error}</p>}
      {view === "review" && run && <>
        <section className="card evidence" aria-labelledby="analysis-title" ref={findings} tabIndex={-1}>
          <div className="section-heading"><div><h2 id="analysis-title">Review findings</h2><p>{run.analysis.start} to {run.analysis.end}</p></div>
            <span className="count">{run.analysis.count} reviews</span></div>
          {(run.analysis.duplicates > 0 || run.analysis.skipped > 0) && <p className="subtle">Excluded {run.analysis.duplicates} duplicates and {run.analysis.skipped} invalid or out-of-window rows.</p>}
          <div className="evidence-grid"><div><h3>Top themes</h3><ol className="themes">
            {run.analysis.themes.slice(0, 3).map((theme) => <li key={theme.label}><div><span>{theme.label}</span><strong>{theme.count}</strong></div>
              <progress max={run.analysis.count} value={theme.count} aria-label={`${theme.label}, ${theme.count} reviews`}/></li>)}
          </ol>{run.analysis.themes.length > 3 && <p className="subtle">Also identified {run.analysis.themes.slice(3).map(({ label, count }) => `${label} (${count})`).join(", ")}.</p>}</div>
          <div><h3>Customer quotes</h3>{run.analysis.quotes.map((item) => <EvidenceQuote key={item.reviewId} item={item}/>)}</div></div>
          {run.analysis.fee && <div className="fee"><h3>Recurring fee issue</h3><h4>{run.analysis.fee.label}</h4><p>{run.analysis.fee.misunderstanding}</p>
            <details><summary>{run.analysis.fee.evidence.length} supporting reviews</summary>{run.analysis.fee.evidence.map((item) => <EvidenceQuote key={item.reviewId} item={item}/>)}</details></div>}
        </section>
        {run.blockedReason && <p className="notice warning" role="status">{run.blockedReason}</p>}
        {run.preview && <><div className="preview-grid">
          <section className="card"><div className="section-heading"><h2>Weekly product pulse</h2>
            <button className="secondary" onClick={() => saveText(run.preview!.pulse, "weekly-product-pulse.md")}>Download MD</button></div><TextPreview text={run.preview.pulse}/></section>
          <FeePreview preview={run.preview} issue={run.analysis.fee?.label}/>
        </div><section className="card approval" aria-labelledby="approval-title">
          <div><h2 id="approval-title">{run.approvedAt ? "Approval recorded" : "Approve this preview"}</h2><p>{run.approvedAt
            ? new Date(run.approvedAt).toLocaleString() : "Approval appends the update to Notes and saves a reusable email draft."}</p></div>
          {!run.approvedAt && <button className="primary" onClick={() => void act()} disabled={Boolean(busy)}>Approve and save</button>}
          {run.approvedAt && <div className="action-results">{(Object.keys(toolLabels) as ToolName[]).map((tool) => {
            const result = run.tools.find((item) => item.tool === tool);
            const label = toolLabels[tool];
            return <div className="action" key={tool}><div><strong>{label.name}</strong><small>{result?.status === "succeeded" ? "Saved" : result?.reason ?? "Awaiting save"}</small></div>
              {result?.resultId ? <a href={`/?${query}view=${label.view}&entry=${result.resultId}`} aria-label={`Open ${label.name.toLowerCase()}`}>Open</a>
                : <button className="secondary" aria-label={`Retry saving ${label.name.toLowerCase()}`} disabled={Boolean(busy)} onClick={() => void act(tool)}>Retry</button>}</div>;
          })}</div>}
        </section></>}
      </>}
      {view === "notes" && library && <div className="library">{library.notes.length === 0
        ? <section className="card empty"><h2>No entries yet</h2><p>Approve a review preview to add the first entry.</p><a href={reviewLink}>Go to review</a></section>
        : library.notes.map(({ id, date, entry, runId: savedRun }) => <article key={id} id={`saved-${id}`} tabIndex={-1} className={`card${entryId === id ? " selected" : ""}`}>
          <div className="section-heading"><div><h2>{entry.identified_fee_issue}</h2><p>{date}</p></div><a href={`/?run=${savedRun}`}>Open review</a></div>
          <TextPreview text={entry.weekly_pulse}/><h3>Fee explanation</h3><ul className="explainer">{entry.explanation_bullets.map((bullet, i) => <li key={i}>{bullet}</li>)}</ul>
          <div className="sources">{entry.source_links.map((link, i) => <a key={link} href={link} target="_blank" rel="noreferrer">Source {i + 1}</a>)}</div>
        </article>)}</div>}
      {view === "drafts" && library && <div className="library">{library.drafts.length === 0
        ? <section className="card empty"><h2>No drafts yet</h2><p>Approve a review preview to create a draft.</p><a href={reviewLink}>Go to review</a></section>
        : library.drafts.map(({ id, subject, body, runId: savedRun }) => <article key={id} id={`saved-${id}`} tabIndex={-1} className={`card${entryId === id ? " selected" : ""}`}>
          <div className="section-heading"><div><h2>{subject}</h2><p>Unsent draft</p></div><DraftActions subject={subject} body={body}/></div>
          <TextPreview text={body}/><a href={`/?run=${savedRun}`}>Open review</a></article>)}</div>}
    </main>
  </>;
}
