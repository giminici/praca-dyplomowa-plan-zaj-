CREATE TABLE IF NOT EXISTS system_settings (
    id SMALLINT PRIMARY KEY CHECK (id = 1),
    academic_year VARCHAR(20) NOT NULL,
    semester VARCHAR(2) NOT NULL CHECK (semester ~ '^[1-8]$'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO system_settings (id, academic_year, semester)
VALUES (1, '', '1')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE system_settings
    ADD COLUMN IF NOT EXISTS academic_year_start DATE,
    ADD COLUMN IF NOT EXISTS academic_year_end DATE,
    ADD COLUMN IF NOT EXISTS session_timeout_minutes SMALLINT NOT NULL DEFAULT 60;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'system_settings'::regclass
          AND conname = 'system_settings_session_timeout_minutes_check'
    ) THEN
        ALTER TABLE system_settings
            ADD CONSTRAINT system_settings_session_timeout_minutes_check
            CHECK (session_timeout_minutes BETWEEN 1 AND 1440);
    END IF;
END $$;
