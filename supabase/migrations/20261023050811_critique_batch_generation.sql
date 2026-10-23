BEGIN;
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
