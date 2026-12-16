DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'plan_zajec'
      AND column_name = 'id_entry_plan'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'plan_zajec'
      AND column_name = 'id_plan_zajec'
  ) THEN
    ALTER TABLE plan_zajec RENAME COLUMN id_entry_plan TO id_plan_zajec;
  END IF;
END $$;
