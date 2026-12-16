ALTER TABLE przedmiot
    ADD COLUMN IF NOT EXISTS kierunek VARCHAR(20);

UPDATE przedmiot
SET kierunek = CASE
    WHEN UPPER(TRIM(COALESCE(specjalnosc, ''))) IN ('INF', 'IDSI')
        THEN UPPER(TRIM(specjalnosc))
    ELSE 'INF+IDSI'
END
WHERE kierunek IS NULL OR TRIM(kierunek) = '';

ALTER TABLE przedmiot
    ALTER COLUMN kierunek SET DEFAULT 'INF+IDSI',
    ALTER COLUMN kierunek SET NOT NULL;
