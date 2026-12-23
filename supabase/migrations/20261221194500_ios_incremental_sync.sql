BEGIN;

-- Match the v1 wire representation. Both the version check and the page
-- reader run with the caller's RLS policies, including for deleted parents.
CREATE VIEW songcraft.mobile_rows WITH (security_invoker = true) AS
  SELECT 'projects:' || p.id AS key, to_jsonb(p) - 'owner_id' AS item FROM songcraft.projects p
  UNION ALL SELECT 'songs:' || s.id, to_jsonb(s) FROM songcraft.songs s
  UNION ALL SELECT 'drafts:' || d.id, to_jsonb(d) FROM songcraft.drafts d
  UNION ALL SELECT 'revisions:' || r.id, to_jsonb(r) FROM songcraft.revisions r
  UNION ALL SELECT 'overrides:' || o.id, to_jsonb(o) FROM songcraft.rhyme_overrides o
  UNION ALL SELECT 'profiles:' || a.id, jsonb_build_object(
    'id', a.id, 'draft_id', a.draft_id, 'text_hash', a.text_hash,
    'analyzer_version', a.analyzer_version, 'profile', a.profile_json::jsonb)
    FROM songcraft.line_analyses a;
GRANT SELECT ON songcraft.mobile_rows TO authenticated;

-- Fingerprint the visible content, including in-place revision edits. A single
-- snapshot of keys also detects deletions without a tombstone retention window.
CREATE FUNCTION public.songcraft_mobile_manifest(known text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH snapshot AS MATERIALIZED (
    SELECT coalesce(jsonb_object_agg(key, md5(item::text)), '{}'::jsonb) AS versions
    FROM songcraft.mobile_rows
  )
  SELECT CASE WHEN md5(versions::text) = known THEN jsonb_build_object('unchanged', true)
    ELSE jsonb_build_object('token', md5(versions::text), 'versions', versions) END
  FROM snapshot WHERE songcraft.verified_user() IS NOT NULL;
$$;

-- Never mix a page from a newer snapshot into an older manifest. Missing or
-- changed rows produce an incomplete response which the client discards.
CREATE FUNCTION public.songcraft_mobile_page(wanted jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(jsonb_object_agg(key, item), '{}'::jsonb)
  FROM songcraft.mobile_rows
  WHERE songcraft.verified_user() IS NOT NULL
    AND key IN (SELECT jsonb_object_keys(wanted) LIMIT 20)
    AND wanted ->> key = md5(item::text);
$$;

REVOKE ALL ON FUNCTION public.songcraft_mobile_manifest(text), public.songcraft_mobile_page(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.songcraft_mobile_manifest(text), public.songcraft_mobile_page(jsonb) TO authenticated;
COMMIT;
