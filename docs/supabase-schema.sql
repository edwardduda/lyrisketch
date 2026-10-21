BEGIN;

CREATE SCHEMA IF NOT EXISTS songcraft;

REVOKE ALL ON SCHEMA songcraft FROM PUBLIC;

CREATE TABLE IF NOT EXISTS songcraft.projects (
	id SERIAL NOT NULL,
	name VARCHAR(120) NOT NULL,
	color VARCHAR(16) NOT NULL,
	sort INTEGER NOT NULL,
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	PRIMARY KEY (id)
);

ALTER TABLE songcraft."projects" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS songcraft.songs (
	id SERIAL NOT NULL,
	project_id INTEGER NOT NULL,
	title VARCHAR(200) NOT NULL,
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(project_id) REFERENCES songcraft.projects (id) ON DELETE CASCADE
);

ALTER TABLE songcraft."songs" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS songcraft.drafts (
	id SERIAL NOT NULL,
	song_id INTEGER NOT NULL,
	name VARCHAR(120) NOT NULL,
	ordinal INTEGER NOT NULL,
	content TEXT NOT NULL,
	is_scaffold BOOLEAN NOT NULL,
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(song_id) REFERENCES songcraft.songs (id) ON DELETE CASCADE
);

ALTER TABLE songcraft."drafts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS songcraft.line_analyses (
	id SERIAL NOT NULL,
	draft_id INTEGER NOT NULL,
	text_hash VARCHAR(32) NOT NULL,
	analyzer_version VARCHAR(40) NOT NULL,
	profile_json TEXT NOT NULL,
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	PRIMARY KEY (id),
	UNIQUE (draft_id, text_hash),
	FOREIGN KEY(draft_id) REFERENCES songcraft.drafts (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ix_songcraft_line_analyses_text_hash ON songcraft.line_analyses (text_hash);

ALTER TABLE songcraft."line_analyses" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS songcraft.revisions (
	id SERIAL NOT NULL,
	draft_id INTEGER NOT NULL,
	content TEXT NOT NULL,
	created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
	PRIMARY KEY (id),
	FOREIGN KEY(draft_id) REFERENCES songcraft.drafts (id) ON DELETE CASCADE
);

ALTER TABLE songcraft."revisions" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS songcraft.rhyme_overrides (
	id SERIAL NOT NULL,
	draft_id INTEGER NOT NULL,
	align_key VARCHAR(120) NOT NULL,
	group_label VARCHAR(8),
	rhyme_type VARCHAR(20),
	PRIMARY KEY (id),
	UNIQUE (draft_id, align_key),
	FOREIGN KEY(draft_id) REFERENCES songcraft.drafts (id) ON DELETE CASCADE
);

ALTER TABLE songcraft."rhyme_overrides" ENABLE ROW LEVEL SECURITY;

COMMIT;
