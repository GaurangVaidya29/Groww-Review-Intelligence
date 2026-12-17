CREATE TABLE IF NOT EXISTS review_runs (
    id uuid PRIMARY KEY,
    owner uuid NOT NULL,
    preview_version uuid NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    approved_at timestamptz,
    CHECK (approved_at IS NULL OR (payload ? 'preview' AND payload->'preview' <> 'null'::jsonb))
);

CREATE INDEX IF NOT EXISTS review_runs_owner_created ON review_runs (owner, created_at DESC);

CREATE TABLE IF NOT EXISTS notes_entries (
    id uuid PRIMARY KEY,
    run_id uuid NOT NULL UNIQUE REFERENCES review_runs(id),
    entry_date date NOT NULL,
    entry jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_drafts (
    id uuid PRIMARY KEY,
    run_id uuid NOT NULL UNIQUE REFERENCES review_runs(id),
    subject text NOT NULL,
    body text NOT NULL,
    status text NOT NULL DEFAULT 'draft' CHECK (status = 'draft'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS tool_results (
    run_id uuid NOT NULL REFERENCES review_runs(id),
    tool_name text NOT NULL CHECK (tool_name IN ('append_notes_entry', 'create_email_draft')),
    status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
    result_id uuid,
    reason text,
    PRIMARY KEY (run_id, tool_name),
    CHECK ((status = 'succeeded') = (result_id IS NOT NULL))
);
