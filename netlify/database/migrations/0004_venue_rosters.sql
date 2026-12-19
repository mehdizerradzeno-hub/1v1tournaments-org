-- One event lock coordinates both categories, attendance, phase and audit.
CREATE TABLE venue_rosters (
  slug text PRIMARY KEY,
  participant_capacity integer NOT NULL CHECK (participant_capacity BETWEEN 2 AND 128),
  backup_capacity integer NOT NULL CHECK (backup_capacity BETWEEN 0 AND 128),
  phase text NOT NULL DEFAULT 'registration'
    CHECK (phase IN ('registration','check-in','finalized','live','complete')),
  locked boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  CHECK (phase IN ('registration','check-in') OR locked)
);

CREATE TABLE venue_entries (
  slug text NOT NULL REFERENCES venue_rosters,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id text NOT NULL CHECK (length(account_id)>0),
  player_name text NOT NULL,
  game_username text NOT NULL DEFAULT '',
  category text NOT NULL CHECK (category IN ('participant','backup')),
  attendance text NOT NULL DEFAULT 'pending' CHECK (attendance IN ('pending','checked-in','absent')),
  departure text CHECK (departure IN ('withdrawn','removed','replaced')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX venue_one_active_seat ON venue_entries (slug, account_id) WHERE departure IS NULL;

CREATE TABLE venue_actions (
  slug text NOT NULL REFERENCES venue_rosters,
  revision integer NOT NULL,
  actor text NOT NULL,
  request_id text NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (slug, revision),
  UNIQUE (slug, actor, request_id)
);
