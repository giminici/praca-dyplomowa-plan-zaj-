-- Historia decyzji w obiegu zatwierdzania planów.
CREATE TABLE IF NOT EXISTS plan_review_history (
  id_plan_review_history SERIAL PRIMARY KEY,
  plan_id INTEGER NOT NULL REFERENCES plan(id_plan) ON DELETE CASCADE,
  plan_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'revision_requested')),
  comment TEXT NOT NULL DEFAULT '',
  reviewed_by INTEGER REFERENCES uzytkownicy(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_plan_review_history_plan
  ON plan_review_history (plan_id, plan_key, reviewed_at DESC);

CREATE OR REPLACE FUNCTION record_plan_review_history()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.comment IS NOT DISTINCT FROM OLD.comment
     AND NEW.reviewed_by IS NOT DISTINCT FROM OLD.reviewed_by
     AND NEW.reviewed_at IS NOT DISTINCT FROM OLD.reviewed_at THEN
    RETURN NEW;
  END IF;

  INSERT INTO plan_review_history (plan_id, plan_key, status, comment, reviewed_by, reviewed_at)
  VALUES (NEW.plan_id, NEW.plan_key, NEW.status, NEW.comment, NEW.reviewed_by, NEW.reviewed_at);

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_plan_reviews_history ON plan_reviews;
CREATE TRIGGER trg_plan_reviews_history
AFTER INSERT OR UPDATE ON plan_reviews
FOR EACH ROW
EXECUTE FUNCTION record_plan_review_history();

-- Powiadomienia w aplikacji (dzwonek w interfejsie użytkownika).
CREATE TABLE IF NOT EXISTS notifications (
  id_notification SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES uzytkownicy(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  plan_id INTEGER REFERENCES plan(id_plan) ON DELETE CASCADE,
  plan_key TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id, is_read, created_at DESC);

CREATE OR REPLACE FUNCTION notify_plan_review_change()
RETURNS TRIGGER AS $$
DECLARE
  notification_title TEXT;
  notification_message TEXT;
BEGIN
  IF NEW.status = 'pending_review' THEN
    notification_title := 'Plan przekazany do rozpatrzenia';
    notification_message := format('Wariant %s czeka na decyzję dyrektora.', NEW.plan_key);

    INSERT INTO notifications (user_id, type, title, message, plan_id, plan_key, metadata)
    SELECT u.id,
           'plan_review_pending',
           notification_title,
           notification_message,
           NEW.plan_id,
           NEW.plan_key,
           jsonb_build_object('status', NEW.status, 'comment', NEW.comment)
      FROM uzytkownicy u
     WHERE LOWER(BTRIM(u.rola)) IN ('dyrektor', 'admin', 'administrator')
       AND (NEW.reviewed_by IS NULL OR u.id <> NEW.reviewed_by);
  ELSIF NEW.status = 'approved' THEN
    notification_title := 'Plan zatwierdzony';
    notification_message := format('Wariant %s został zatwierdzony przez %s.',
      NEW.plan_key,
      COALESCE((SELECT login FROM uzytkownicy WHERE id = NEW.reviewed_by), 'dyrektora'));

    INSERT INTO notifications (user_id, type, title, message, plan_id, plan_key, metadata)
    SELECT u.id,
           'plan_review_approved',
           notification_title,
           notification_message,
           NEW.plan_id,
           NEW.plan_key,
           jsonb_build_object('status', NEW.status, 'comment', NEW.comment)
      FROM uzytkownicy u
     WHERE LOWER(BTRIM(u.rola)) = 'planista'
       AND (NEW.reviewed_by IS NULL OR u.id <> NEW.reviewed_by);
  ELSIF NEW.status = 'revision_requested' THEN
    notification_title := 'Plan cofnięty do poprawy';
    notification_message := format('Wariant %s wymaga poprawy: %s',
      NEW.plan_key,
      COALESCE(NULLIF(NEW.comment, ''), 'brak dodatkowego komentarza'));

    INSERT INTO notifications (user_id, type, title, message, plan_id, plan_key, metadata)
    SELECT u.id,
           'plan_review_revision_requested',
           notification_title,
           notification_message,
           NEW.plan_id,
           NEW.plan_key,
           jsonb_build_object('status', NEW.status, 'comment', NEW.comment)
      FROM uzytkownicy u
     WHERE LOWER(BTRIM(u.rola)) = 'planista'
       AND (NEW.reviewed_by IS NULL OR u.id <> NEW.reviewed_by);
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_plan_reviews_notifications ON plan_reviews;
CREATE TRIGGER trg_plan_reviews_notifications
AFTER INSERT OR UPDATE ON plan_reviews
FOR EACH ROW
EXECUTE FUNCTION notify_plan_review_change();

-- Zgłoszenie nowej dostępności przez wykładowcę -> powiadomienie planistów.
CREATE OR REPLACE FUNCTION notify_availability_proposal()
RETURNS TRIGGER AS $$
DECLARE
  lecturer_name TEXT;
BEGIN
  SELECT NULLIF(BTRIM(CONCAT_WS(' ', imie, nazwisko)), '')
    INTO lecturer_name
    FROM wykladowca
   WHERE idwykladowca = NEW.wykladowca_id;

  INSERT INTO notifications (user_id, type, title, message, metadata)
  SELECT u.id,
         'availability_proposal',
         'Nowe zgłoszenie dostępności',
         format('%s zgłosił(a) dostępność na %s, semestr %s (%s).',
           COALESCE(lecturer_name, 'Wykładowca'),
           NEW.rok_akademicki,
           NEW.semestr_numer,
           NEW.tryb_studiow),
         jsonb_build_object(
           'wykladowcaId', NEW.wykladowca_id,
           'rokAkademicki', NEW.rok_akademicki,
           'semestrNumer', NEW.semestr_numer,
           'trybStudiow', NEW.tryb_studiow,
           'specjalnosc', NEW.specjalnosc
         )
    FROM uzytkownicy u
   WHERE LOWER(BTRIM(u.rola)) = 'planista';

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_availability_proposed_notifications ON wykladowca_availability_proposed;
CREATE TRIGGER trg_availability_proposed_notifications
AFTER INSERT OR UPDATE ON wykladowca_availability_proposed
FOR EACH ROW
EXECUTE FUNCTION notify_availability_proposal();

-- Zatwierdzenie dostępności przez planistę -> powiadomienie konta wykładowcy.
CREATE OR REPLACE FUNCTION notify_availability_approved()
RETURNS TRIGGER AS $$
DECLARE
  lecturer_user_id INTEGER;
BEGIN
  SELECT uzytkownicy_id INTO lecturer_user_id
    FROM wykladowca
   WHERE idwykladowca = NEW.wykladowca_id;

  IF lecturer_user_id IS NOT NULL THEN
    INSERT INTO notifications (user_id, type, title, message, metadata)
    VALUES (
      lecturer_user_id,
      'availability_approved',
      'Dostępność zatwierdzona',
      format('Twoja dostępność na %s, semestr %s (%s) została zatwierdzona przez planistę.',
        NEW.rok_akademicki,
        NEW.semestr_numer,
        NEW.tryb_studiow),
      jsonb_build_object(
        'wykladowcaId', NEW.wykladowca_id,
        'rokAkademicki', NEW.rok_akademicki,
        'semestrNumer', NEW.semestr_numer,
        'trybStudiow', NEW.tryb_studiow,
        'specjalnosc', NEW.specjalnosc
      )
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_availability_approved_notifications ON wykladowca_availability;
CREATE TRIGGER trg_availability_approved_notifications
AFTER INSERT OR UPDATE ON wykladowca_availability
FOR EACH ROW
EXECUTE FUNCTION notify_availability_approved();

-- Zmiana publikacji planu (w raporcie metadata.publishedSelections) -> powiadomienie planistów i dyrektorów.
CREATE OR REPLACE FUNCTION notify_plan_publication_change()
RETURNS TRIGGER AS $$
DECLARE
  old_selections JSONB;
  new_selections JSONB;
BEGIN
  old_selections := COALESCE(OLD.zawartosc -> 'metadata' -> 'publishedSelections', '[]'::jsonb);
  new_selections := COALESCE(NEW.zawartosc -> 'metadata' -> 'publishedSelections', '[]'::jsonb);

  IF old_selections IS NOT DISTINCT FROM new_selections THEN
    RETURN NEW;
  END IF;

  INSERT INTO notifications (user_id, type, title, message, plan_id, plan_key, metadata)
  SELECT u.id,
         'plan_publication_changed',
         'Zmieniono publikację planu',
         format('Zmieniono zakres opublikowanych wariantów planu #%s.', NEW.plan_id_fk),
         NEW.plan_id_fk,
         NULL,
         jsonb_build_object('publishedSelections', new_selections)
    FROM uzytkownicy u
   WHERE LOWER(BTRIM(u.rola)) IN ('planista', 'dyrektor', 'admin', 'administrator');

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_raport_publication_notifications ON raport;
CREATE TRIGGER trg_raport_publication_notifications
AFTER UPDATE OF zawartosc ON raport
FOR EACH ROW
EXECUTE FUNCTION notify_plan_publication_change();
