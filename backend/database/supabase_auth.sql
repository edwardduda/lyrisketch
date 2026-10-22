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
