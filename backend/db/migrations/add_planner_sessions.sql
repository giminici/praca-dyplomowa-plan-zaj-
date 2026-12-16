CREATE TABLE IF NOT EXISTS planner_sessions (
    user_id INTEGER NOT NULL REFERENCES uzytkownicy(id) ON DELETE CASCADE,
    session_token UUID NOT NULL UNIQUE,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
DECLARE
    user_id_primary_key TEXT;
BEGIN
    SELECT conname
    INTO user_id_primary_key
    FROM pg_constraint
    WHERE conrelid = 'planner_sessions'::regclass
      AND contype = 'p'
      AND array_length(conkey, 1) = 1
      AND conkey[1] = (
          SELECT attnum
          FROM pg_attribute
          WHERE attrelid = 'planner_sessions'::regclass
            AND attname = 'user_id'
            AND NOT attisdropped
      );

    IF user_id_primary_key IS NOT NULL THEN
        EXECUTE format(
            'ALTER TABLE planner_sessions DROP CONSTRAINT %I',
            user_id_primary_key
        );
    END IF;
END $$;
