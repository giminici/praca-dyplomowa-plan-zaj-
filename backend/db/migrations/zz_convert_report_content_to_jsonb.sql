DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'raport'
      AND column_name = 'zawartosc'
      AND data_type <> 'jsonb'
  ) THEN
    ALTER TABLE raport
      ALTER COLUMN zawartosc TYPE JSONB
      USING NULLIF(BTRIM(zawartosc::text), '')::jsonb;
  END IF;
END $$;
