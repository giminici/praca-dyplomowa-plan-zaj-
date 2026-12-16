ALTER TABLE zajecia
  ADD COLUMN IF NOT EXISTS tydzien_od SMALLINT,
  ADD COLUMN IF NOT EXISTS tydzien_do SMALLINT,
  ADD COLUMN IF NOT EXISTS cykl_tygodniowy VARCHAR(20) NOT NULL DEFAULT 'co_tydzien';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'zajecia_tydzien_od_range'
      AND conrelid = 'zajecia'::regclass
  ) THEN
    ALTER TABLE zajecia
      ADD CONSTRAINT zajecia_tydzien_od_range CHECK (tydzien_od IS NULL OR tydzien_od BETWEEN 1 AND 52);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'zajecia_tydzien_do_range'
      AND conrelid = 'zajecia'::regclass
  ) THEN
    ALTER TABLE zajecia
      ADD CONSTRAINT zajecia_tydzien_do_range CHECK (tydzien_do IS NULL OR tydzien_do BETWEEN 1 AND 52);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'zajecia_tydzien_range_order'
      AND conrelid = 'zajecia'::regclass
  ) THEN
    ALTER TABLE zajecia
      ADD CONSTRAINT zajecia_tydzien_range_order CHECK (tydzien_od IS NULL OR tydzien_do IS NULL OR tydzien_do >= tydzien_od);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'zajecia_cykl_tygodniowy_values'
      AND conrelid = 'zajecia'::regclass
  ) THEN
    ALTER TABLE zajecia
      ADD CONSTRAINT zajecia_cykl_tygodniowy_values CHECK (cykl_tygodniowy IN ('co_tydzien', 'co_2_tygodnie'));
  END IF;
END $$;