BEGIN;

CREATE TABLE songcraft.mobile_receipts (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  result jsonb,
  PRIMARY KEY (owner_id, operation_id)
);
ALTER TABLE songcraft.mobile_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_mobile_receipts ON songcraft.mobile_receipts TO authenticated
  USING (owner_id = (SELECT auth.uid())) WITH CHECK (owner_id = (SELECT auth.uid()));
GRANT SELECT, INSERT ON songcraft.mobile_receipts TO authenticated;

-- Each page is one consistent database snapshot. Reconcile deletions only after
-- reading every page of a refresh. Existing web writes need no special endpoint.
CREATE FUNCTION public.songcraft_mobile_library(kind text, after_id integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE kind
    WHEN 'projects' THEN (SELECT coalesce(jsonb_agg(to_jsonb(p) - 'owner_id' ORDER BY p.id), '[]')
      FROM (SELECT * FROM songcraft.projects WHERE id > after_id ORDER BY id LIMIT 20) p)
    WHEN 'songs' THEN (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]')
      FROM (SELECT * FROM songcraft.songs WHERE id > after_id ORDER BY id LIMIT 20) s)
    WHEN 'drafts' THEN (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.id), '[]')
      FROM (SELECT * FROM songcraft.drafts WHERE id > after_id ORDER BY id LIMIT 20) d)
    WHEN 'revisions' THEN (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]')
      FROM (SELECT * FROM songcraft.revisions WHERE id > after_id ORDER BY id LIMIT 20) r)
    WHEN 'overrides' THEN (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]')
      FROM (SELECT * FROM songcraft.rhyme_overrides WHERE id > after_id ORDER BY id LIMIT 20) r)
    WHEN 'profiles' THEN (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]')
      FROM (SELECT id, draft_id, text_hash, analyzer_version, profile_json::jsonb AS profile
        FROM songcraft.line_analyses WHERE id > after_id ORDER BY id LIMIT 20) p)
  END
  WHERE songcraft.verified_user() IS NOT NULL;
$$;

CREATE FUNCTION public.songcraft_mobile_mutate(operation_id uuid, action text, data jsonb, expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  actor uuid := songcraft.verified_user();
  target jsonb;
  result jsonb;
  sid integer := (data->>'song_id')::integer;
  did integer := (data->>'draft_id')::integer;
  pid integer := (data->>'project_id')::integer;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Sign in to synchronize' USING ERRCODE = '42501'; END IF;
  IF action NOT IN ('projects.create','projects.update','projects.delete','songs.create','songs.update','songs.delete',
      'drafts.create','drafts.update','drafts.delete','drafts.scaffold','rhymes.set') THEN
    RAISE EXCEPTION 'Unknown sync operation' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text || '/' || operation_id::text, 0));
  SELECT r.result INTO result FROM songcraft.mobile_receipts r
    WHERE r.owner_id = actor AND r.operation_id = songcraft_mobile_mutate.operation_id;
  IF FOUND THEN RETURN result; END IF;

  IF action IN ('projects.update','projects.delete') THEN
    SELECT to_jsonb(p) INTO target FROM songcraft.projects p WHERE p.id = pid FOR UPDATE;
    IF action = 'projects.delete' AND target IS NOT NULL THEN
      PERFORM 1 FROM songcraft.songs WHERE project_id = pid ORDER BY id FOR UPDATE;
      target := target || jsonb_build_object('songs', (SELECT coalesce(jsonb_object_agg(id, updated_at), '{}')
        FROM songcraft.songs WHERE project_id = pid));
    END IF;
  ELSIF action IN ('songs.update','songs.delete') THEN
    SELECT to_jsonb(s) INTO target FROM songcraft.songs s WHERE s.id = sid FOR UPDATE;
  ELSIF did IS NOT NULL THEN
    PERFORM 1 FROM songcraft.songs WHERE id = (SELECT song_id FROM songcraft.drafts WHERE id = did) FOR UPDATE;
    SELECT to_jsonb(d) INTO target FROM songcraft.drafts d WHERE d.id = did FOR UPDATE;
    IF action = 'drafts.scaffold' AND target IS NOT NULL THEN
      target := target || jsonb_build_object('scaffold', (SELECT id FROM songcraft.drafts
        WHERE song_id = (target->>'song_id')::integer AND is_scaffold ORDER BY id LIMIT 1));
    ELSIF action = 'rhymes.set' AND target IS NOT NULL THEN
      target := target || jsonb_build_object('override', (SELECT jsonb_build_object('group', group_label, 'type', rhyme_type)
        FROM songcraft.rhyme_overrides WHERE draft_id = did AND align_key = data->>'align_key'));
    END IF;
  END IF;

  IF action NOT IN ('projects.create', 'songs.create', 'drafts.create') AND expected IS NULL THEN
    RAISE EXCEPTION 'A previous value is required' USING ERRCODE = '22023';
  END IF;
  IF expected IS NOT NULL AND (target IS NULL OR NOT (target @> expected)
      OR (expected ? 'songs' AND target->'songs' IS DISTINCT FROM expected->'songs')) THEN
    -- The original draft remains intact. Retry returns the same recovered draft.
    IF action = 'drafts.update' AND data ? 'content' THEN
      sid := coalesce((target->>'song_id')::integer, (data->>'recovery_song_id')::integer);
      IF NOT EXISTS (SELECT 1 FROM songcraft.songs WHERE id = sid) THEN
        target := public.songcraft_api('projects.create', '{"name":"Recovered Songs","color":"#7cb4f0"}');
        target := public.songcraft_api('songs.create', jsonb_build_object('project_id', target->'id',
          'title', coalesce(data->>'recovery_title', 'Recovered Song'), 'content', data->'content'));
        result := jsonb_build_object('status', 'recovered', 'value', target, 'newSong', true);
      ELSE
        target := public.songcraft_api('drafts.create', jsonb_build_object('song_id', sid,
          'name', left(coalesce(data->>'recovery_name', 'Draft'), 100) || ' (Recovered)', 'content', data->'content'));
        result := jsonb_build_object('status', 'recovered', 'value', target);
      END IF;
    ELSE
      RETURN jsonb_build_object('status', 'conflict');
    END IF;
  ELSE
    result := jsonb_build_object('status', 'applied', 'value', public.songcraft_api(action, data));
  END IF;
  INSERT INTO songcraft.mobile_receipts VALUES (actor, operation_id, result);
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.songcraft_mobile_library(text, integer),
  public.songcraft_mobile_mutate(uuid, text, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.songcraft_mobile_library(text, integer),
  public.songcraft_mobile_mutate(uuid, text, jsonb, jsonb) TO authenticated;

-- Preserve a cleanup record after the Auth row and the DB outbox cascade away.
CREATE TABLE songcraft.account_cleanup (
  owner_id uuid PRIMARY KEY,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_check_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE songcraft.account_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON songcraft.account_cleanup FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.songcraft_account_cleanup(action text, owner uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF action = 'register' THEN
    INSERT INTO songcraft.account_cleanup (owner_id) VALUES (owner) ON CONFLICT DO NOTHING;
  ELSIF action = 'pending' THEN
    RETURN (SELECT coalesce(jsonb_agg(j.owner_id), '[]') FROM (
      SELECT c.owner_id FROM songcraft.account_cleanup c
      WHERE next_check_at <= clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = c.owner_id)
      ORDER BY next_check_at LIMIT 10
    ) j);
  ELSIF action IN ('paths', 'retry', 'finish') AND EXISTS
    (SELECT 1 FROM songcraft.account_cleanup WHERE owner_id = owner)
    AND NOT EXISTS (SELECT 1 FROM auth.users WHERE id = owner) THEN
    IF action = 'paths' THEN
      RETURN (SELECT coalesce(jsonb_agg(p.name), '[]') FROM (
        SELECT name FROM storage.objects WHERE bucket_id = 'critique-interactions' AND name LIKE owner::text || '/%'
        ORDER BY name LIMIT 100
      ) p);
    END IF;
    IF action = 'finish' THEN
      DELETE FROM songcraft.account_cleanup
        WHERE owner_id = owner AND registered_at < clock_timestamp() - interval '24 hours';
    END IF;
    -- Check again after any previously in-flight archive write has finished.
    UPDATE songcraft.account_cleanup SET next_check_at = clock_timestamp() + interval '5 minutes'
      WHERE owner_id = owner;
  END IF;
  RETURN 'null'::jsonb;
END;
$$;
REVOKE ALL ON FUNCTION public.songcraft_account_cleanup(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.songcraft_account_cleanup(text, uuid) TO service_role;

COMMIT;
