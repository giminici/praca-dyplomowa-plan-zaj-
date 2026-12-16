CREATE TABLE IF NOT EXISTS plan_reviews (
  plan_id INTEGER NOT NULL REFERENCES plan(id_plan) ON DELETE CASCADE,
  plan_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'revision_requested')),
  comment TEXT NOT NULL DEFAULT '',
  reviewed_by INTEGER REFERENCES uzytkownicy(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (plan_id, plan_key)
);
