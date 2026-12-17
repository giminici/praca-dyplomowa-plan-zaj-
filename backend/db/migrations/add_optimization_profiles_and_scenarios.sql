-- add_optimization_profiles_and_scenarios.sql
-- Profile optymalizacji, nazwy scenariuszy i metadane planu.

ALTER TABLE plan
  ADD COLUMN IF NOT EXISTS optimization_profile VARCHAR(50) DEFAULT 'balanced';

ALTER TABLE plan
  ADD COLUMN IF NOT EXISTS scenario_name VARCHAR(150);

ALTER TABLE plan
  ADD COLUMN IF NOT EXISTS scenario_description TEXT;

ALTER TABLE plan
  ADD COLUMN IF NOT EXISTS scenario_metadata JSONB DEFAULT '{}'::jsonb;

ALTER TABLE plan
  ADD COLUMN IF NOT EXISTS parent_plan_id INT REFERENCES plan(id_plan) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_plan_scenario_created ON plan (data_utworzenia DESC);
CREATE INDEX IF NOT EXISTS idx_plan_scenario_name ON plan (scenario_name);
