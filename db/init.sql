-- Auto-run by Postgres on first container startup (files in
-- /docker-entrypoint-initdb.d/ are executed automatically).

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- provides gen_random_uuid()

CREATE TABLE IF NOT EXISTS deployments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            TEXT NOT NULL,
    repo_url        TEXT NOT NULL,
    subdomain       TEXT UNIQUE NOT NULL,
    image_tag       TEXT,
    container_id    TEXT,
    build_strategy  TEXT,
    internal_port   INTEGER,
    -- pending -> building -> running -> stopped -> failed -> removed
    status          TEXT NOT NULL DEFAULT 'pending',
    error_message   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_deployments_status ON deployments (status);
