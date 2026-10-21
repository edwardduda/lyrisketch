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
	FOREIGN KEY(draft_id) REFERENCES songcraft.drafts (id) ON DELETE CASCADE,
	UNIQUE (draft_id, text_hash)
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
	FOREIGN KEY(draft_id) REFERENCES songcraft.drafts (id) ON DELETE CASCADE,
	UNIQUE (draft_id, align_key)
);

ALTER TABLE songcraft."rhyme_overrides" ENABLE ROW LEVEL SECURITY;

-- Server-only Data API. Invoker privileges; never callable with a browser key.
GRANT USAGE ON SCHEMA songcraft TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA songcraft TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA songcraft TO service_role;

CREATE INDEX IF NOT EXISTS songs_project_idx ON songcraft.songs(project_id);
CREATE INDEX IF NOT EXISTS drafts_song_idx ON songcraft.drafts(song_id);
CREATE INDEX IF NOT EXISTS revisions_draft_idx ON songcraft.revisions(draft_id, created_at, id);

CREATE OR REPLACE FUNCTION songcraft.song_detail(sid integer)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT to_jsonb(s) || jsonb_build_object('drafts', COALESCE(
    (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.ordinal, d.id)
       FROM songcraft.drafts d WHERE d.song_id = s.id), '[]'::jsonb))
  FROM songcraft.songs s WHERE s.id = sid;
$$;

CREATE OR REPLACE FUNCTION songcraft.draft_input(did integer)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT to_jsonb(d) || jsonb_build_object(
    'profiles', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'text_hash', a.text_hash, 'analyzer_version', a.analyzer_version,
      'profile', a.profile_json::jsonb)) FROM songcraft.line_analyses a
      WHERE a.draft_id = d.id), '[]'::jsonb),
    'overrides', COALESCE((SELECT jsonb_agg(to_jsonb(o))
      FROM songcraft.rhyme_overrides o WHERE o.draft_id = d.id), '[]'::jsonb))
  FROM songcraft.drafts d WHERE d.id = did;
$$;

CREATE OR REPLACE FUNCTION songcraft.analysis_context(did integer)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('draft', songcraft.draft_input(d.id),
    'scaffold', CASE WHEN d.is_scaffold THEN NULL ELSE (
      SELECT songcraft.draft_input(s.id) FROM songcraft.drafts s
      WHERE s.song_id = d.song_id AND s.is_scaffold ORDER BY s.id LIMIT 1) END)
  FROM songcraft.drafts d WHERE d.id = did;
$$;

CREATE OR REPLACE FUNCTION songcraft.save_content(did integer, content text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  d songcraft.drafts%ROWTYPE;
  r songcraft.revisions%ROWTYPE;
  t timestamp := timezone('utc', clock_timestamp());
BEGIN
  SELECT * INTO d FROM songcraft.drafts WHERE id = did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002'; END IF;
  IF d.content = content THEN RETURN; END IF;
  UPDATE songcraft.drafts SET content = save_content.content, updated_at = t WHERE id = did;
  UPDATE songcraft.songs SET updated_at = t WHERE id = d.song_id;
  SELECT * INTO r FROM songcraft.revisions WHERE draft_id = did
    ORDER BY created_at DESC, id DESC LIMIT 1 FOR UPDATE;
  IF FOUND AND t - r.created_at < interval '2 minutes'
     AND (SELECT count(*) FROM songcraft.revisions WHERE draft_id = did) > 1 THEN
    UPDATE songcraft.revisions SET content = save_content.content WHERE id = r.id;
  ELSE
    INSERT INTO songcraft.revisions(draft_id, content, created_at) VALUES(did, content, t);
  END IF;
END;
$$;

-- Profiles are produced by the Worker, and can only be persisted by the server role.
CREATE OR REPLACE FUNCTION songcraft.store_profiles(did integer, version text, profiles jsonb, live_hashes jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  DELETE FROM songcraft.line_analyses a WHERE a.draft_id = did
    AND (a.analyzer_version <> version OR a.text_hash NOT IN (SELECT jsonb_array_elements_text(live_hashes)));
  INSERT INTO songcraft.line_analyses(draft_id, text_hash, analyzer_version, profile_json, created_at)
    SELECT did, p->>'text_hash', version, p::text, timezone('utc', clock_timestamp())
    FROM jsonb_array_elements(profiles) p
    ON CONFLICT(draft_id, text_hash) DO UPDATE SET
      analyzer_version = EXCLUDED.analyzer_version, profile_json = EXCLUDED.profile_json,
      created_at = EXCLUDED.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.songcraft_api(action text, data jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  pid integer := (data->>'project_id')::integer;
  sid integer := (data->>'song_id')::integer;
  did integer := (data->>'draft_id')::integer;
  rid integer := (data->>'revision_id')::integer;
  p songcraft.projects%ROWTYPE;
  s songcraft.songs%ROWTYPE;
  d songcraft.drafts%ROWTYPE;
  r songcraft.revisions%ROWTYPE;
  t timestamp := timezone('utc', clock_timestamp());
  content text := COALESCE(data->>'content', '');
  ordinal integer;
  scaffold songcraft.drafts%ROWTYPE;
  result jsonb;
BEGIN
  CASE action
  WHEN 'ready' THEN
    PERFORM 1 FROM songcraft.projects LIMIT 1;
    RETURN jsonb_build_object('ok', true);
  WHEN 'projects.list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.sort, x.id), '[]'::jsonb)
      INTO result FROM songcraft.projects x;
    RETURN result;
  WHEN 'projects.create' THEN
    INSERT INTO songcraft.projects(name, color, sort, created_at)
      VALUES(data->>'name', COALESCE(data->>'color', '#7cb4f0'),
        (SELECT COALESCE(max(sort), 0) + 1 FROM songcraft.projects), t) RETURNING * INTO p;
    RETURN to_jsonb(p);
  WHEN 'songs.list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.updated_at DESC, x.id DESC), '[]'::jsonb)
      INTO result FROM songcraft.songs x
      WHERE (pid IS NULL OR x.project_id = pid)
        AND (COALESCE(data->>'q', '') = '' OR x.title ILIKE '%' || (data->>'q') || '%'
          OR EXISTS(SELECT 1 FROM songcraft.drafts y WHERE y.song_id = x.id
            AND y.content ILIKE '%' || (data->>'q') || '%'));
    RETURN result;
  ELSE NULL;
  END CASE;

  IF action IN ('projects.update', 'projects.delete', 'songs.create') THEN
    SELECT * INTO p FROM songcraft.projects WHERE id = pid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Project not found' USING ERRCODE = 'P0002'; END IF;
    IF action = 'projects.update' THEN
      UPDATE songcraft.projects SET
        name = CASE WHEN data ? 'name' THEN data->>'name' ELSE p.name END,
        color = CASE WHEN data ? 'color' THEN data->>'color' ELSE p.color END,
        sort = CASE WHEN data ? 'sort' THEN (data->>'sort')::integer ELSE p.sort END
        WHERE id = pid RETURNING * INTO p;
      RETURN to_jsonb(p);
    ELSIF action = 'projects.delete' THEN
      DELETE FROM songcraft.projects WHERE id = pid;
      RETURN NULL;
    ELSE
      INSERT INTO songcraft.songs(project_id, title, created_at, updated_at)
        VALUES(pid, COALESCE(data->>'title', 'Untitled'), t, t) RETURNING * INTO s;
      INSERT INTO songcraft.drafts(song_id, name, ordinal, content, is_scaffold, created_at, updated_at)
        VALUES(s.id, 'Draft 1', 0, content, true, t, t) RETURNING * INTO d;
      INSERT INTO songcraft.revisions(draft_id, content, created_at) VALUES(d.id, content, t);
      RETURN songcraft.song_detail(s.id);
    END IF;
  END IF;

  IF action IN ('songs.get', 'songs.update', 'songs.delete', 'drafts.create') THEN
    SELECT * INTO s FROM songcraft.songs WHERE id = sid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Song not found' USING ERRCODE = 'P0002'; END IF;
    IF action = 'songs.get' THEN RETURN songcraft.song_detail(sid);
    ELSIF action = 'songs.delete' THEN
      DELETE FROM songcraft.songs WHERE id = sid;
      RETURN NULL;
    ELSIF action = 'songs.update' THEN
      IF data ? 'project_id' THEN
        PERFORM 1 FROM songcraft.projects WHERE id = pid;
        IF NOT FOUND THEN RAISE EXCEPTION 'Project not found' USING ERRCODE = 'P0002'; END IF;
      END IF;
      UPDATE songcraft.songs SET
        title = CASE WHEN data ? 'title' THEN data->>'title' ELSE s.title END,
        project_id = CASE WHEN data ? 'project_id' THEN pid ELSE s.project_id END,
        updated_at = t WHERE id = sid;
      RETURN songcraft.song_detail(sid);
    ELSE
      IF data->>'copy_from' IS NOT NULL THEN
        SELECT x.content INTO content FROM songcraft.drafts x WHERE x.id = (data->>'copy_from')::integer;
        IF NOT FOUND THEN RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002'; END IF;
      END IF;
      SELECT COALESCE(max(x.ordinal), 0) + 1 INTO ordinal FROM songcraft.drafts x WHERE x.song_id = sid;
      INSERT INTO songcraft.drafts(song_id, name, ordinal, content, is_scaffold, created_at, updated_at)
        VALUES(sid, COALESCE(NULLIF(data->>'name', ''), 'Draft ' || (ordinal + 1)), ordinal,
          content, false, t, t) RETURNING * INTO d;
      INSERT INTO songcraft.revisions(draft_id, content, created_at) VALUES(d.id, content, t);
      UPDATE songcraft.songs SET updated_at = t WHERE id = sid;
      RETURN to_jsonb(d);
    END IF;
  END IF;

  -- All draft operations lock the song before the draft. This also serializes
  -- saves and scaffold switches against analysis without a lock-order deadlock.
  PERFORM 1 FROM songcraft.songs WHERE id = (SELECT song_id FROM songcraft.drafts WHERE id = did) FOR UPDATE;
  SELECT * INTO d FROM songcraft.drafts WHERE id = did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002'; END IF;
  CASE action
  WHEN 'drafts.get' THEN RETURN to_jsonb(d);
  WHEN 'drafts.update' THEN
    IF data ? 'name' THEN UPDATE songcraft.drafts SET name = data->>'name' WHERE id = did; END IF;
    IF data ? 'content' THEN PERFORM songcraft.save_content(did, content); END IF;
    SELECT to_jsonb(x) INTO result FROM songcraft.drafts x WHERE x.id = did;
    RETURN result;
  WHEN 'drafts.delete' THEN
    IF d.is_scaffold THEN
      RAISE EXCEPTION 'Choose another scaffold before deleting this draft' USING ERRCODE = 'P0001';
    END IF;
    DELETE FROM songcraft.drafts WHERE id = did;
    RETURN NULL;
  WHEN 'drafts.scaffold' THEN
    PERFORM 1 FROM songcraft.songs WHERE id = d.song_id FOR UPDATE;
    UPDATE songcraft.drafts SET is_scaffold = (id = did) WHERE song_id = d.song_id;
    SELECT to_jsonb(x) INTO result FROM songcraft.drafts x WHERE x.id = did;
    RETURN result;
  WHEN 'revisions.list' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at, x.id), '[]'::jsonb)
      INTO result FROM songcraft.revisions x WHERE x.draft_id = did;
    RETURN result;
  WHEN 'revisions.restore' THEN
    SELECT * INTO r FROM songcraft.revisions WHERE id = rid AND draft_id = did;
    IF NOT FOUND THEN RAISE EXCEPTION 'Revision not found in this draft' USING ERRCODE = 'P0002'; END IF;
    PERFORM songcraft.save_content(did, r.content);
    SELECT to_jsonb(x) INTO result FROM songcraft.drafts x WHERE x.id = did;
    RETURN result;
  WHEN 'analysis.commit' THEN
    IF d.content IS DISTINCT FROM data->>'expected_content' THEN
      RAISE EXCEPTION 'This draft changed during analysis. Run analysis again.' USING ERRCODE = 'P0001';
    END IF;
    IF data->>'scaffold_id' IS NOT NULL THEN
      SELECT * INTO scaffold FROM songcraft.drafts WHERE song_id = d.song_id AND is_scaffold FOR UPDATE;
      IF NOT FOUND OR scaffold.id <> (data->>'scaffold_id')::integer OR scaffold.id = did
         OR scaffold.content IS DISTINCT FROM data->>'scaffold_content' THEN
        RAISE EXCEPTION 'The scaffold changed during analysis. Run comparison again.' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    IF data ? 'content' THEN PERFORM songcraft.save_content(did, content); END IF;
    PERFORM songcraft.store_profiles(did, data->>'analyzer_version', data->'profiles', data->'live_hashes');
    IF data->>'scaffold_id' IS NOT NULL THEN
      PERFORM songcraft.store_profiles(scaffold.id, data->>'analyzer_version', data->'scaffold_profiles', data->'scaffold_live_hashes');
    END IF;
    RETURN songcraft.analysis_context(did);
  WHEN 'analysis.context' THEN RETURN songcraft.analysis_context(did);
  WHEN 'rhymes.set' THEN
    IF data->>'group' IS NULL AND data->>'type' IS NULL THEN
      DELETE FROM songcraft.rhyme_overrides WHERE draft_id = did AND align_key = data->>'align_key';
    ELSE
      INSERT INTO songcraft.rhyme_overrides(draft_id, align_key, group_label, rhyme_type)
        VALUES(did, data->>'align_key', data->>'group', data->>'type')
        ON CONFLICT(draft_id, align_key) DO UPDATE SET
          group_label = EXCLUDED.group_label, rhyme_type = EXCLUDED.rhyme_type;
    END IF;
    RETURN songcraft.analysis_context(did);
  ELSE RAISE EXCEPTION 'Unknown operation' USING ERRCODE = '22023';
  END CASE;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA songcraft FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA songcraft TO service_role;
REVOKE ALL ON FUNCTION public.songcraft_api(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.songcraft_api(text, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';


COMMIT;
