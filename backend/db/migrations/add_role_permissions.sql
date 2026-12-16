CREATE TABLE IF NOT EXISTS role_permissions (
  rola VARCHAR(50) PRIMARY KEY,
  permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]
);

INSERT INTO role_permissions (rola, permissions) VALUES
  ('administrator', ARRAY['users','students','lecturers','subjects','classes','rooms','groups','reports']),
  ('planista', ARRAY['classes','rooms','groups','reports']),
  ('dyrektor', ARRAY['users','students','lecturers','subjects','classes','rooms','groups','reports']),
  ('pracownik dziekanatu', ARRAY['students','lecturers','subjects','classes','rooms','groups','reports']),
  ('pracownik_dziekanatu', ARRAY['students','lecturers','subjects','classes','rooms','groups','reports']),
  ('pracownik-dziekanatu', ARRAY['students','lecturers','subjects','classes','rooms','groups','reports'])
ON CONFLICT (rola) DO NOTHING;

DELETE FROM role_permissions WHERE LOWER(rola) = 'student';
