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

-- Hosted Supabase only. Apply before supabase_rpc.sql, in the same transaction.
-- The service-only commit uses invoker privileges to recheck confirmation.
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT SELECT (id, email_confirmed_at, is_anonymous) ON auth.users TO service_role;

CREATE TABLE IF NOT EXISTS songcraft.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  first_name text NOT NULL CHECK (char_length(first_name) BETWEEN 1 AND 100),
  last_name text NOT NULL CHECK (char_length(last_name) BETWEEN 1 AND 100)
);
ALTER TABLE songcraft.profiles ENABLE ROW LEVEL SECURITY;

-- No default during the backfill: shared projects deliberately stay unowned.
ALTER TABLE songcraft.projects ADD COLUMN IF NOT EXISTS owner_id uuid
  REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS projects_owner_idx ON songcraft.projects(owner_id, sort, id);

-- A private, fixed-search-path lookup is the only privileged user lookup.
-- Confirmation is checked from auth.users, never from user-editable metadata.
CREATE OR REPLACE FUNCTION songcraft.verified_user()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT id FROM auth.users
  WHERE id = (SELECT auth.uid()) AND email_confirmed_at IS NOT NULL
    AND NOT COALESCE(is_anonymous, false);
$$;
REVOKE ALL ON FUNCTION songcraft.verified_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION songcraft.verified_user() TO authenticated;
ALTER TABLE songcraft.projects ALTER COLUMN owner_id SET DEFAULT songcraft.verified_user();

CREATE OR REPLACE FUNCTION songcraft.create_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  first_name text := btrim(NEW.raw_user_meta_data->>'first_name');
  last_name text := btrim(NEW.raw_user_meta_data->>'last_name');
BEGIN
  IF first_name IS NULL OR char_length(first_name) NOT BETWEEN 1 AND 100
    OR last_name IS NULL OR char_length(last_name) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'First and last name are required (at most 100 characters each).';
  END IF;
  INSERT INTO songcraft.profiles(id, first_name, last_name)
    VALUES(NEW.id, first_name, last_name);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION songcraft.create_profile() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS songcraft_create_profile ON auth.users;
CREATE TRIGGER songcraft_create_profile AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION songcraft.create_profile();

-- Existing Auth users with complete names receive profiles without inventing names.
INSERT INTO songcraft.profiles(id, first_name, last_name)
  SELECT id, btrim(raw_user_meta_data->>'first_name'), btrim(raw_user_meta_data->>'last_name')
  FROM auth.users WHERE char_length(btrim(raw_user_meta_data->>'first_name')) BETWEEN 1 AND 100
    AND char_length(btrim(raw_user_meta_data->>'last_name')) BETWEEN 1 AND 100
  ON CONFLICT(id) DO NOTHING;

DROP POLICY IF EXISTS own_profile ON songcraft.profiles;
CREATE POLICY own_profile ON songcraft.profiles FOR SELECT TO authenticated
  USING (id = (SELECT songcraft.verified_user()));
DROP POLICY IF EXISTS own_projects ON songcraft.projects;
CREATE POLICY own_projects ON songcraft.projects FOR ALL TO authenticated
  USING (owner_id = (SELECT songcraft.verified_user()))
  WITH CHECK (owner_id = (SELECT songcraft.verified_user()));
DROP POLICY IF EXISTS own_songs ON songcraft.songs;
CREATE POLICY own_songs ON songcraft.songs FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM songcraft.projects p WHERE p.id = project_id))
  WITH CHECK (EXISTS (SELECT 1 FROM songcraft.projects p WHERE p.id = project_id));
DROP POLICY IF EXISTS own_drafts ON songcraft.drafts;
CREATE POLICY own_drafts ON songcraft.drafts FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM songcraft.songs s WHERE s.id = song_id))
  WITH CHECK (EXISTS (SELECT 1 FROM songcraft.songs s WHERE s.id = song_id));
DROP POLICY IF EXISTS own_revisions ON songcraft.revisions;
CREATE POLICY own_revisions ON songcraft.revisions FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM songcraft.drafts d WHERE d.id = draft_id))
  WITH CHECK (EXISTS (SELECT 1 FROM songcraft.drafts d WHERE d.id = draft_id));
DROP POLICY IF EXISTS own_rhymes ON songcraft.rhyme_overrides;
CREATE POLICY own_rhymes ON songcraft.rhyme_overrides FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM songcraft.drafts d WHERE d.id = draft_id))
  WITH CHECK (EXISTS (SELECT 1 FROM songcraft.drafts d WHERE d.id = draft_id));
DROP POLICY IF EXISTS own_analyses ON songcraft.line_analyses;
CREATE POLICY own_analyses ON songcraft.line_analyses FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM songcraft.drafts d WHERE d.id = draft_id));

REVOKE ALL ON ALL TABLES IN SCHEMA songcraft FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA songcraft FROM anon, authenticated;
GRANT USAGE ON SCHEMA songcraft TO authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA songcraft TO authenticated;
GRANT INSERT(name, color, sort, created_at), UPDATE(name, color, sort), DELETE
  ON songcraft.projects TO authenticated;
GRANT INSERT, UPDATE, DELETE ON songcraft.songs, songcraft.drafts,
  songcraft.revisions, songcraft.rhyme_overrides TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA songcraft TO authenticated;


-- Ordinary operations run with the authenticated caller and Row Level Security.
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
  result jsonb;
BEGIN
  IF songcraft.verified_user() IS NULL THEN
    RAISE EXCEPTION 'A confirmed account is required' USING ERRCODE = '42501';
  END IF;
  CASE action
  WHEN 'profile.get' THEN
    SELECT to_jsonb(x) INTO result FROM songcraft.profiles x WHERE x.id = (SELECT auth.uid());
    RETURN result;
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

-- This endpoint is service-only. The Worker supplies the independently verified
-- actor, never a user id from a request body. Ownership is rechecked under locks.
CREATE OR REPLACE FUNCTION public.songcraft_commit_analysis(actor_user_id uuid, data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  did integer := (data->>'draft_id')::integer;
  d songcraft.drafts%ROWTYPE;
  scaffold songcraft.drafts%ROWTYPE;
  content text := COALESCE(data->>'content', '');
BEGIN
  IF actor_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id = actor_user_id AND email_confirmed_at IS NOT NULL
      AND NOT COALESCE(is_anonymous, false)
  ) THEN
    RAISE EXCEPTION 'A confirmed account is required' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM songcraft.songs s JOIN songcraft.projects p ON p.id = s.project_id
    WHERE s.id = (SELECT song_id FROM songcraft.drafts WHERE id = did)
      AND p.owner_id = actor_user_id FOR UPDATE OF p, s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO d FROM songcraft.drafts WHERE id = did FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002'; END IF;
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
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA songcraft FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION songcraft.verified_user(), songcraft.song_detail(integer),
  songcraft.draft_input(integer), songcraft.analysis_context(integer),
  songcraft.save_content(integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION songcraft.song_detail(integer), songcraft.draft_input(integer),
  songcraft.analysis_context(integer), songcraft.save_content(integer, text),
  songcraft.store_profiles(integer, text, jsonb, jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.songcraft_api(text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.songcraft_api(text, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.songcraft_commit_analysis(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.songcraft_commit_analysis(uuid, jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';


-- Critique records are accessible only through the authenticated Worker and this
-- service-only, SECURITY INVOKER RPC. Never grant browser roles table access.
CREATE TABLE IF NOT EXISTS songcraft.critique_consent (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  epoch integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS songcraft.critiques (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  draft_id integer REFERENCES songcraft.drafts(id) ON DELETE SET NULL,
  input jsonb NOT NULL,
  audit jsonb NOT NULL,
  result jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','truncated','empty','failed')),
  consent boolean NOT NULL,
  consent_epoch integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deadline timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS critiques_owner_draft_idx ON songcraft.critiques(owner_id, draft_id, created_at DESC);
CREATE INDEX IF NOT EXISTS critiques_pending_idx ON songcraft.critiques(owner_id, deadline) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS songcraft.critique_feedback (
  event_id uuid PRIMARY KEY,
  critique_id uuid NOT NULL REFERENCES songcraft.critiques(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  rating text NOT NULL CHECK (rating IN ('like','dislike')),
  category text CHECK (category IN ('misunderstood','assumptions','generic','inaccurate','focus','tone','other')),
  explanation text NOT NULL DEFAULT '',
  correction text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (rating <> 'dislike' OR (category IS NOT NULL AND length(btrim(explanation)) > 0)),
  CHECK (length(explanation) <= 4000 AND length(correction) <= 10000)
);
CREATE INDEX IF NOT EXISTS critique_feedback_request_idx ON songcraft.critique_feedback(critique_id, created_at DESC, event_id DESC);
ALTER TABLE songcraft.critique_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE songcraft.critiques ENABLE ROW LEVEL SECURITY;
ALTER TABLE songcraft.critique_feedback ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON songcraft.critique_consent, songcraft.critiques, songcraft.critique_feedback FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON songcraft.critique_consent, songcraft.critiques, songcraft.critique_feedback TO service_role;

CREATE OR REPLACE FUNCTION public.songcraft_critique(action text, actor_user_id uuid, data jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  r songcraft.critiques;
  c songcraft.critique_consent;
  f songcraft.critique_feedback;
  output jsonb;
  did integer := (data->>'draft_id')::integer;
  rid uuid := (data->>'id')::uuid;
  enabled_value boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = actor_user_id
    AND email_confirmed_at IS NOT NULL AND NOT COALESCE(is_anonymous, false)) THEN
    RAISE EXCEPTION 'Confirmed account required' USING ERRCODE = '42501';
  END IF;
  IF action IN ('consent', 'consent.set', 'create') THEN
    -- Serialize consent changes and request creation for an accurate snapshot.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(actor_user_id::text, 87));
    INSERT INTO songcraft.critique_consent(owner_id) VALUES(actor_user_id) ON CONFLICT DO NOTHING;
    SELECT * INTO c FROM songcraft.critique_consent WHERE owner_id = actor_user_id FOR UPDATE;
    IF action = 'consent.set' THEN
      enabled_value := (data->>'enabled')::boolean;
      IF enabled_value IS NULL THEN RAISE EXCEPTION 'Consent required' USING ERRCODE = '22023'; END IF;
      UPDATE songcraft.critique_consent SET enabled = enabled_value,
        epoch = epoch + CASE WHEN NOT enabled_value AND enabled THEN 1 ELSE 0 END,
        updated_at = now() WHERE owner_id = actor_user_id RETURNING * INTO c;
    END IF;
    IF action <> 'create' THEN RETURN jsonb_build_object('enabled', c.enabled); END IF;
    SELECT * INTO r FROM songcraft.critiques WHERE id = rid;
    IF FOUND THEN
      IF r.owner_id <> actor_user_id OR r.input <> data->'input' THEN
        RAISE EXCEPTION 'Request ID already used with different input' USING ERRCODE = 'P0001';
      END IF;
      RETURN jsonb_build_object('created', false, 'id', r.id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM songcraft.drafts d JOIN songcraft.songs s ON s.id = d.song_id
      JOIN songcraft.projects p ON p.id = s.project_id WHERE d.id = did AND p.owner_id = actor_user_id) THEN
      RAISE EXCEPTION 'Draft not found' USING ERRCODE = 'P0002';
    END IF;
    IF data->'input'->>'parent_id' IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM songcraft.critiques WHERE id = (data->'input'->>'parent_id')::uuid
        AND owner_id = actor_user_id AND draft_id = did) THEN
      RAISE EXCEPTION 'Original critique not found' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM songcraft.critiques WHERE owner_id = actor_user_id AND status = 'pending' AND deadline > now() AND COALESCE(audit->>'generation_mode', 'immediate') <> 'batch') THEN
      RAISE EXCEPTION 'A critique is already running. Check history before trying again.' USING ERRCODE = 'P0001';
    END IF;
    IF (SELECT count(*) FROM songcraft.critiques WHERE owner_id = actor_user_id AND status = 'pending' AND deadline > now()) >= 20 THEN
      RAISE EXCEPTION 'Your critique queue is full. Wait for a result before requesting another.' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO songcraft.critiques(id, owner_id, draft_id, input, audit, consent, consent_epoch, deadline)
      VALUES(rid, actor_user_id, did, data->'input', data->'audit', c.enabled, c.epoch,
        now() + make_interval(secs => (data->>'timeout_seconds')::integer + 60));
    RETURN jsonb_build_object('created', true, 'id', rid);
  END IF;
  IF action IN ('complete', 'feedback', 'get') THEN
    SELECT * INTO r FROM songcraft.critiques WHERE id = rid AND owner_id = actor_user_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Critique not found' USING ERRCODE = 'P0002'; END IF;
    IF action = 'complete' AND r.status = 'pending' THEN
      UPDATE songcraft.critiques SET result = data->'result', status = data->>'status' WHERE id = rid;
    ELSIF action = 'feedback' THEN
      IF r.status NOT IN ('completed','truncated') OR COALESCE(r.result->>'response','') = '' THEN
        RAISE EXCEPTION 'This critique has no response to rate' USING ERRCODE = 'P0001';
      END IF;
      SELECT * INTO f FROM songcraft.critique_feedback WHERE event_id = (data->>'event_id')::uuid;
      IF FOUND THEN
        IF f.owner_id <> actor_user_id OR f.critique_id <> rid OR f.rating <> data->>'rating'
          OR f.category IS DISTINCT FROM data->>'category' OR f.explanation <> data->>'explanation'
          OR f.correction <> data->>'correction' THEN
          RAISE EXCEPTION 'Feedback ID already used' USING ERRCODE = 'P0001';
        END IF;
      ELSE
        INSERT INTO songcraft.critique_feedback(event_id, critique_id, owner_id, rating, category, explanation, correction)
          VALUES((data->>'event_id')::uuid, rid, actor_user_id, data->>'rating', data->>'category',
            COALESCE(data->>'explanation',''), COALESCE(data->>'correction',''));
      END IF;
    END IF;
  ELSIF action NOT IN ('list','export') THEN
    RAISE EXCEPTION 'Unknown critique action' USING ERRCODE = '22023';
  END IF;
  IF action = 'export' THEN
    -- Operator-only dataset extraction. This RPC is never accessible to browser roles.
    SELECT COALESCE(jsonb_agg(x.record ORDER BY x.id), '[]') INTO output FROM (
      SELECT q.id, jsonb_build_object('schema_version', 1, 'id', q.id, 'owner_id', q.owner_id,
        'draft_id', q.draft_id, 'input', q.input, 'audit', q.audit, 'result', q.result,
        'status', CASE WHEN q.status = 'pending' AND q.deadline < now() THEN 'interrupted' ELSE q.status END,
        'created_at', q.created_at, 'consent', q.consent, 'consent_epoch', q.consent_epoch,
        'feedback_history', COALESCE((SELECT jsonb_agg(to_jsonb(b) - 'owner_id' - 'critique_id' ORDER BY b.created_at, b.event_id)
          FROM songcraft.critique_feedback b WHERE b.critique_id = q.id AND b.created_at <= (data->>'until')::timestamptz), '[]')) AS record
      FROM songcraft.critiques q LEFT JOIN songcraft.critique_consent cc ON cc.owner_id = q.owner_id
      LEFT JOIN LATERAL (SELECT rating FROM songcraft.critique_feedback WHERE critique_id = q.id
        AND created_at <= (data->>'until')::timestamptz ORDER BY created_at DESC, event_id DESC LIMIT 1) latest ON true
      WHERE (CASE WHEN COALESCE((data->>'training')::boolean, false)
        THEN q.consent AND cc.enabled AND q.consent_epoch = cc.epoch ELSE q.owner_id = actor_user_id END)
        AND (data->>'after' IS NULL OR q.id > (data->>'after')::uuid)
        AND q.created_at <= (data->>'until')::timestamptz
        AND (data->>'from' IS NULL OR q.created_at >= (data->>'from')::timestamptz)
        AND (data->>'to' IS NULL OR q.created_at <= (data->>'to')::timestamptz)
        AND (data->>'focus' IS NULL OR q.input->>'focus' = data->>'focus')
        AND (data->>'outcome' IS NULL OR (CASE WHEN q.status = 'pending' AND q.deadline < now() THEN 'interrupted' ELSE q.status END) = data->>'outcome')
        AND (data->>'rating' IS NULL OR (data->>'rating' = 'rated' AND latest.rating IS NOT NULL)
          OR (data->>'rating' = 'unrated' AND latest.rating IS NULL) OR latest.rating = data->>'rating')
      ORDER BY q.id LIMIT 5
    ) x;
    RETURN output;
  END IF;
  SELECT COALESCE(jsonb_agg(x.record ORDER BY x.created_at DESC, x.id DESC), '[]') INTO output FROM (
    SELECT q.id, q.created_at, jsonb_build_object('id', q.id, 'draft_id', q.draft_id, 'input', q.input,
      'created_at', q.created_at, 'consent', q.consent,
      'delivery', COALESCE(q.audit->>'generation_mode', 'immediate'),
      'status', CASE WHEN q.status = 'pending' AND q.deadline < now() THEN 'interrupted' ELSE q.status END,
      'response', q.result->>'response', 'error', q.result->>'error',
      'feedback', (SELECT to_jsonb(b) - 'owner_id' - 'critique_id' FROM songcraft.critique_feedback b
        WHERE b.critique_id = q.id ORDER BY b.created_at DESC, b.event_id DESC LIMIT 1)) AS record
    FROM songcraft.critiques q WHERE q.owner_id = actor_user_id
      AND (CASE WHEN action = 'list' THEN q.draft_id = did AND (data->>'before' IS NULL OR q.created_at < (data->>'before')::timestamptz) ELSE q.id = rid END)
    ORDER BY q.created_at DESC, q.id DESC LIMIT 50
  ) x;
  IF action = 'list' THEN RETURN output; END IF;
  RETURN output->0;
END;
$$;
REVOKE ALL ON FUNCTION public.songcraft_critique(text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.songcraft_critique(text, uuid, jsonb) TO service_role;

-- Transactional JSONL log. Every event is durable before the Worker uploads it to
-- private object storage. Immutable paths make concurrent uploads/retries safe.
CREATE TABLE IF NOT EXISTS songcraft.critique_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  object_path text NOT NULL UNIQUE,
  jsonl text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archived_at timestamptz
);
ALTER TABLE songcraft.critique_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON songcraft.critique_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON songcraft.critique_log TO service_role;
CREATE INDEX IF NOT EXISTS critique_log_pending_idx ON songcraft.critique_log(created_at, id) WHERE archived_at IS NULL;

CREATE OR REPLACE FUNCTION songcraft.log_critique_event()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  r songcraft.critiques;
  event_id uuid := gen_random_uuid();
  event_type text;
  record jsonb;
  oid uuid;
  path text;
BEGIN
  IF TG_TABLE_NAME = 'critique_consent' THEN
    IF TG_OP = 'UPDATE' AND OLD.enabled = NEW.enabled AND OLD.epoch = NEW.epoch THEN RETURN NEW; END IF;
    oid := NEW.owner_id;
    event_type := 'consent';
    record := jsonb_build_object('enabled', NEW.enabled, 'epoch', NEW.epoch);
    path := oid::text || '/consent/' || event_id::text || '.jsonl';
  ELSE
    IF TG_TABLE_NAME = 'critique_feedback' THEN
      SELECT * INTO r FROM songcraft.critiques WHERE id = NEW.critique_id;
      event_type := 'feedback';
    ELSE
      IF TG_OP = 'UPDATE' AND OLD.status = NEW.status AND OLD.result IS NOT DISTINCT FROM NEW.result THEN RETURN NEW; END IF;
      r := NEW;
      event_type := CASE WHEN TG_OP = 'INSERT' THEN 'request' WHEN NEW.status = 'pending' THEN 'batch_submitted' ELSE 'result' END;
    END IF;
    oid := r.owner_id;
    path := oid::text || '/' || r.id::text || '/' || event_id::text || '.jsonl';
    record := jsonb_build_object('id', r.id, 'draft_id', r.draft_id, 'input', r.input,
      'audit', r.audit, 'result', r.result, 'status', r.status, 'created_at', r.created_at,
      'consent', r.consent, 'consent_epoch', r.consent_epoch,
      'feedback_history', COALESCE((SELECT jsonb_agg(to_jsonb(f) - 'owner_id' - 'critique_id' ORDER BY f.created_at, f.event_id)
        FROM songcraft.critique_feedback f WHERE f.critique_id = r.id), '[]'));
  END IF;
  INSERT INTO songcraft.critique_log(id, owner_id, object_path, jsonl)
    VALUES(event_id, oid, path, (jsonb_build_object('schema_version', 1, 'event_id', event_id,
      'event_type', event_type, 'recorded_at', clock_timestamp(), 'owner_id', oid, 'interaction', record))::text || E'\n');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION songcraft.log_critique_event() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION songcraft.log_critique_event() TO service_role;
DROP TRIGGER IF EXISTS critique_log_request ON songcraft.critiques;
CREATE TRIGGER critique_log_request AFTER INSERT OR UPDATE ON songcraft.critiques FOR EACH ROW EXECUTE FUNCTION songcraft.log_critique_event();
DROP TRIGGER IF EXISTS critique_log_feedback ON songcraft.critique_feedback;
CREATE TRIGGER critique_log_feedback AFTER INSERT ON songcraft.critique_feedback FOR EACH ROW EXECUTE FUNCTION songcraft.log_critique_event();
DROP TRIGGER IF EXISTS critique_log_consent ON songcraft.critique_consent;
CREATE TRIGGER critique_log_consent AFTER INSERT OR UPDATE ON songcraft.critique_consent FOR EACH ROW EXECUTE FUNCTION songcraft.log_critique_event();

CREATE OR REPLACE FUNCTION public.songcraft_critique_archive(action text, event_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE output jsonb;
BEGIN
  IF action = 'pending' THEN
    SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.created_at, x.id), '[]') INTO output FROM (
      SELECT id, object_path, jsonl, created_at FROM songcraft.critique_log WHERE archived_at IS NULL ORDER BY created_at, id LIMIT 5
    ) x;
    RETURN output;
  ELSIF action = 'ack' THEN
    UPDATE songcraft.critique_log SET archived_at = COALESCE(archived_at, now()) WHERE id = event_id;
    RETURN '{}'::jsonb;
  END IF;
  RAISE EXCEPTION 'Unknown archive action' USING ERRCODE = '22023';
END;
$$;
REVOKE ALL ON FUNCTION public.songcraft_critique_archive(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.songcraft_critique_archive(text, uuid) TO service_role;


-- Private queue metadata. Inference submission is never retried automatically.
CREATE TABLE IF NOT EXISTS songcraft.critique_batches (
  critique_id uuid PRIMARY KEY REFERENCES songcraft.critiques(id) ON DELETE CASCADE,
  next_poll_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE songcraft.critique_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE songcraft.critique_batches FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE songcraft.critique_batches TO service_role;

CREATE OR REPLACE FUNCTION public.songcraft_critique_batch(action text, data jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE r songcraft.critiques; output jsonb;
BEGIN
  IF action = 'ready' THEN RETURN '{}'::jsonb;
  ELSIF action = 'attach' THEN
    SELECT * INTO r FROM songcraft.critiques WHERE id = (data->>'id')::uuid FOR UPDATE;
    IF NOT FOUND OR r.audit->>'generation_mode' IS DISTINCT FROM 'batch' THEN
      RAISE EXCEPTION 'Batch request not found' USING ERRCODE = 'P0002';
    END IF;
    IF r.status <> 'pending' OR r.result->'batch'->>'id' IS NOT NULL THEN RETURN '{}'::jsonb; END IF;
    IF COALESCE(data->'batch'->>'id','') = '' THEN RAISE EXCEPTION 'Batch ID required' USING ERRCODE = '22023'; END IF;
    UPDATE songcraft.critiques SET result = jsonb_build_object('batch', data->'batch'), deadline = now() + interval '25 hours' WHERE id = r.id;
    INSERT INTO songcraft.critique_batches(critique_id) VALUES(r.id) ON CONFLICT DO NOTHING;
    RETURN '{}'::jsonb;
  ELSIF action = 'claim' THEN
    -- A lease limits overlapping cron/browser polling. Expiry permits recovery.
    WITH picked AS (
      SELECT b.critique_id FROM songcraft.critique_batches b JOIN songcraft.critiques q ON q.id = b.critique_id
      WHERE q.status = 'pending' AND b.next_poll_at <= now()
        AND (data->>'owner_id' IS NULL OR q.owner_id = (data->>'owner_id')::uuid)
        AND (data->>'id' IS NULL OR q.id = (data->>'id')::uuid)
      ORDER BY b.next_poll_at, b.critique_id LIMIT 5 FOR UPDATE OF b SKIP LOCKED
    ), claimed AS (
      UPDATE songcraft.critique_batches b SET next_poll_at = now() + interval '2 minutes'
      FROM picked p WHERE b.critique_id = p.critique_id RETURNING b.critique_id
    ) SELECT COALESCE(jsonb_agg(jsonb_build_object('id', q.id, 'owner_id', q.owner_id,
      'audit', q.audit, 'result', q.result, 'deadline', q.deadline, 'created_at', q.created_at)), '[]') INTO output
      FROM claimed c JOIN songcraft.critiques q ON q.id = c.critique_id;
    RETURN output;
  END IF;
  RAISE EXCEPTION 'Unknown batch action' USING ERRCODE = '22023';
END;
$$;
REVOKE ALL ON FUNCTION public.songcraft_critique_batch(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.songcraft_critique_batch(text, jsonb) TO service_role;


COMMIT;
