import { Workspace } from "./workspace";

export default async function Home({ searchParams }: { searchParams: Promise<{ view?: string; run?: string; entry?: string }> }) {
  const { view, run, entry } = await searchParams;
  const setup = [
    { name: "DATABASE_URL", ready: Boolean(process.env.DATABASE_URL?.trim()) },
    { name: "GROQ_API_KEY", ready: Boolean(process.env.GROQ_API_KEY?.trim()) },
    { name: "SESSION_SECRET", ready: Buffer.byteLength(process.env.SESSION_SECRET ?? "") >= 32 },
  ];
  return <Workspace view={view === "notes" || view === "drafts" ? view : "review"} runId={run} entryId={entry}
    missingSettings={setup.filter(({ ready }) => !ready).map(({ name }) => name)} />;
}
