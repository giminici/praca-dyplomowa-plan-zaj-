-- Status "pending_review" pozwala planiście przekazać wariant planu do poczekalni,
-- zanim stanie się widoczny dla studentów, wykładowców i gości.
ALTER TABLE plan_reviews
  DROP CONSTRAINT IF EXISTS plan_reviews_status_check;

ALTER TABLE plan_reviews
  ADD CONSTRAINT plan_reviews_status_check
  CHECK (status IN ('pending_review', 'approved', 'revision_requested'));
