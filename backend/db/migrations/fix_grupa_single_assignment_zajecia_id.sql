-- Repair assignments created while the old backend still used student.zajecia_id
-- as the visible group. Only single group rows per student are repaired, so future
-- multi-group assignments are not collapsed if migrations are run again.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'student'
      AND column_name = 'zajecia_id'
  ) THEN
    EXECUTE $migration$
      UPDATE grupa g
      SET zajecia_id = s.zajecia_id
      FROM student s
      WHERE g.student_id = s.idstudent
        AND g.zajecia_id IS NULL
        AND s.zajecia_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM zajecia z
          WHERE z.idzajecia = s.zajecia_id
        )
        AND (
          SELECT COUNT(*)
          FROM grupa gx
          WHERE gx.student_id = g.student_id
        ) = 1
    $migration$;
  END IF;
END $$;
