CREATE TABLE IF NOT EXISTS weekend_session_dates (
    id_weekend_session_date SERIAL PRIMARY KEY,
    session_date DATE NOT NULL,
    end_date DATE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE weekend_session_dates
    ADD COLUMN IF NOT EXISTS end_date DATE;

UPDATE weekend_session_dates
SET end_date = session_date
WHERE end_date IS NULL;

ALTER TABLE weekend_session_dates
    ALTER COLUMN end_date SET NOT NULL;

ALTER TABLE weekend_session_dates
    DROP CONSTRAINT IF EXISTS weekend_session_dates_session_date_key;

CREATE UNIQUE INDEX IF NOT EXISTS weekend_session_dates_range_key
    ON weekend_session_dates (session_date, end_date);
