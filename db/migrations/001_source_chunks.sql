CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS source_chunks (
    collection text NOT NULL,
    chunk_id text NOT NULL,
    source_id text NOT NULL,
    source_url text NOT NULL,
    publisher text NOT NULL,
    fee_tags text[] NOT NULL,
    checked_on date,
    section text NOT NULL,
    page integer CHECK (page > 0),
    chunk_text text NOT NULL,
    token_count integer NOT NULL CHECK (token_count > 0),
    text_hash text NOT NULL,
    embedding_model text NOT NULL,
    embedding_dimensions integer NOT NULL CHECK (embedding_dimensions > 0),
    embedding vector NOT NULL,
    PRIMARY KEY (collection, chunk_id),
    CHECK (vector_dims(embedding) = embedding_dimensions)
);
