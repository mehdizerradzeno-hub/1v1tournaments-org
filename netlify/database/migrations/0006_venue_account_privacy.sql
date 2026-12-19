-- No backfill of private identity data. R2 records use the legacy resolver.
ALTER TABLE public.venue_entries ADD COLUMN account_key text
  CHECK (account_key IS NULL OR account_key ~ '^[0-9a-f]{40}\.json$');
CREATE INDEX venue_account_lookup ON public.venue_entries (account_id, slug);
CREATE INDEX venue_actor_lookup ON public.venue_actions (actor, slug);

CREATE TABLE public.venue_deleted_accounts (
  fingerprint bytea PRIMARY KEY
);

-- Only the fixed redaction operation can edit historical audit fields.
CREATE FUNCTION public.redact_venue_account(principal text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  event_slug text;
  affected integer := 0;
  next_revision integer;
BEGIN
  IF principal IS NULL OR length(principal) = 0 OR principal LIKE 'redacted:%' THEN
    RAISE EXCEPTION 'Invalid venue account';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(principal, 417));
  INSERT INTO public.venue_deleted_accounts VALUES (sha256(convert_to(principal, 'UTF8')))
    ON CONFLICT DO NOTHING;
  FOR event_slug IN
    SELECT slug FROM public.venue_entries WHERE account_id = principal
    UNION
    SELECT slug FROM public.venue_actions WHERE actor IN ('host:' || principal, 'player:' || principal)
    ORDER BY slug
  LOOP
    UPDATE public.venue_rosters SET revision = revision + 1 WHERE slug = event_slug
      RETURNING revision INTO next_revision;
    UPDATE public.venue_entries e
      SET account_id = 'redacted:' || gen_random_uuid(), account_key = NULL,
          player_name = 'Deleted Player', game_username = '',
          departure = CASE WHEN r.phase IN ('registration','check-in') AND e.departure IS NULL
                           THEN 'removed' ELSE e.departure END
      FROM public.venue_rosters r
      WHERE e.slug = event_slug AND r.slug = e.slug AND e.account_id = principal;
    UPDATE public.venue_actions
      SET actor = split_part(actor, ':', 1) || ':redacted:' || gen_random_uuid(),
          request_id = gen_random_uuid()::text, details = '{"redacted":true}'::jsonb
      WHERE slug = event_slug AND actor IN ('host:' || principal, 'player:' || principal);
    INSERT INTO public.venue_actions(slug,revision,actor,request_id,action,details)
      VALUES(event_slug,next_revision,'system:privacy',gen_random_uuid()::text,'redact-account','{}');
    affected := affected + 1;
  END LOOP;
  RETURN affected;
END $$;
REVOKE ALL ON FUNCTION public.redact_venue_account(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netlifydb_readonly') THEN
    GRANT SELECT ON public.venue_deleted_accounts TO netlifydb_readonly;
    GRANT UPDATE (player_name) ON public.venue_entries TO netlifydb_readonly;
    GRANT EXECUTE ON FUNCTION public.redact_venue_account(text) TO netlifydb_readonly;
  END IF;
END $$;
