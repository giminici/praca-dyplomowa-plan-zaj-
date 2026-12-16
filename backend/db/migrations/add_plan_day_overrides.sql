CREATE TABLE IF NOT EXISTS plan_day_overrides (
    id_plan_day_override SERIAL PRIMARY KEY,
    plan_id INTEGER NOT NULL REFERENCES plan(id_plan) ON DELETE CASCADE,
    plan_key TEXT NOT NULL,
    override_date DATE NOT NULL,
    source_day VARCHAR(20) NOT NULL CHECK (
        source_day IN ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
    ),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (plan_id, plan_key, override_date)
);

CREATE TABLE IF NOT EXISTS global_plan_day_overrides (
    id_plan_day_override SERIAL PRIMARY KEY,
    override_date DATE NOT NULL UNIQUE,
    source_day VARCHAR(20) NOT NULL CHECK (
        source_day IN ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')
    ),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO global_plan_day_overrides (override_date, source_day)
SELECT DISTINCT ON (override_date) override_date, source_day
FROM plan_day_overrides
ORDER BY override_date, id_plan_day_override
ON CONFLICT (override_date) DO NOTHING;
