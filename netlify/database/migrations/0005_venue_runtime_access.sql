-- Match the existing Netlify runtime role. No deletes or ledger updates.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'netlifydb_readonly') THEN
    GRANT SELECT, INSERT ON venue_rosters, venue_entries, venue_actions TO netlifydb_readonly;
    GRANT UPDATE (participant_capacity, backup_capacity, phase, locked, revision)
      ON venue_rosters TO netlifydb_readonly;
    GRANT UPDATE (category, attendance, departure) ON venue_entries TO netlifydb_readonly;
  END IF;
END $$;
