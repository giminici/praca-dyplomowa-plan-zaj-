-- Historia wersji planów: każda zmiana raportu planu tworzy nową migawkę.
CREATE TABLE IF NOT EXISTS plan_versions (
  id_plan_version SERIAL PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES plan(id_plan) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES uzytkownicy(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (plan_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_plan_versions_plan_created
  ON plan_versions (plan_id, created_at DESC);

CREATE OR REPLACE FUNCTION archive_plan_version()
RETURNS TRIGGER AS $$
DECLARE
  next_version INTEGER;
  version_reason TEXT;
  version_user_text TEXT;
  version_user_id INTEGER;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.zawartosc IS NOT DISTINCT FROM OLD.zawartosc THEN
    RETURN NEW;
  END IF;

  -- Blokada wiersza planu serializuje równoległe zapisy wersji.
  PERFORM id_plan FROM plan WHERE id_plan = NEW.plan_id_fk FOR UPDATE;

  version_reason := NULLIF(current_setting('app.plan_version_reason', true), '');
  IF version_reason IS NULL THEN
    version_reason := CASE
      WHEN TG_OP = 'INSERT' THEN 'Utworzenie planu'
      ELSE 'Aktualizacja planu'
    END;
  END IF;

  version_user_text := current_setting('app.plan_version_user_id', true);
  IF version_user_text ~ '^[0-9]+$' THEN
    version_user_id := version_user_text::INTEGER;
  ELSE
    version_user_id := NULL;
  END IF;

  SELECT COALESCE(MAX(version_number), 0) + 1
    INTO next_version
    FROM plan_versions
   WHERE plan_id = NEW.plan_id_fk;

  INSERT INTO plan_versions (plan_id, version_number, snapshot, reason, created_by)
  VALUES (NEW.plan_id_fk, next_version, NEW.zawartosc, version_reason, version_user_id);

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_raport_archive_plan_version ON raport;
CREATE TRIGGER trg_raport_archive_plan_version
AFTER INSERT OR UPDATE ON raport
FOR EACH ROW
EXECUTE FUNCTION archive_plan_version();

-- Migawka dla planów zapisanych przed wdrożeniem wersjonowania.
WITH numbered AS (
  SELECT r.plan_id_fk,
         r.zawartosc,
         r.data_utworzenia,
         ROW_NUMBER() OVER (PARTITION BY r.plan_id_fk ORDER BY r.id_raport) AS version_number
    FROM raport r
)
INSERT INTO plan_versions (plan_id, version_number, snapshot, reason, created_at)
SELECT n.plan_id_fk,
       n.version_number,
       n.zawartosc,
       'Migracja istniejącego planu',
       COALESCE(n.data_utworzenia, NOW())
  FROM numbered n
 WHERE n.zawartosc IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM plan_versions pv WHERE pv.plan_id = n.plan_id_fk
   )
 ORDER BY n.plan_id_fk, n.version_number;
