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
