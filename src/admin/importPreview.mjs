const isPositiveInteger = (value) => Number.isInteger(Number(value)) && Number(value) > 0

export const validateImportPayload = (payload, target, references = {}) => {
  const errors = []
  const validIds = (collection, id) => collection.some((item) => Number(item.id) === Number(id))

  if (target === 'student') {
    if (!isPositiveInteger(payload.nr_albumu)) errors.push('Brak poprawnego numeru albumu')
    if (!payload.login && !payload.uzytkownicy_id) errors.push('Brak loginu lub ID konta')
  }

  if (target === 'lecturer') {
    if (!String(payload.imie || '').trim()) errors.push('Brak imienia')
    if (!String(payload.nazwisko || '').trim()) errors.push('Brak nazwiska')
  }

  if (target === 'subject') {
    if (!String(payload.nazwa || '').trim()) errors.push('Brak nazwy przedmiotu')
    if (payload.ilosc_godz != null && (!Number.isFinite(Number(payload.ilosc_godz)) || Number(payload.ilosc_godz) <= 0)) {
      errors.push('Liczba godzin musi być większa od zera')
    }
    if (payload.wykladowca_id != null && !validIds(references.lecturers || [], payload.wykladowca_id)) {
      errors.push('Nie znaleziono wykładowcy o podanym ID')
    }
  }

  if (target === 'class') {
    if (!isPositiveInteger(payload.przedmiot_id)
      || !validIds(references.subjects || [], payload.przedmiot_id)) {
      errors.push('Nie znaleziono przedmiotu o podanym ID')
    }
    if (!String(payload.typ || '').trim()) errors.push('Brak typu zajęć')
    if (payload.czas && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(payload.czas).trim())) {
      errors.push('Nieprawidłowy format czasu')
    }
    if (payload.wykladowca_id != null && !validIds(references.lecturers || [], payload.wykladowca_id)) {
      errors.push('Nie znaleziono wykładowcy o podanym ID')
    }
    if (payload.sala_id != null && !validIds(references.rooms || [], payload.sala_id)) {
      errors.push('Nie znaleziono sali o podanym ID')
    }
  }

  return errors
}

export const getSafePreviewFields = (row) => {
  if (Array.isArray(row)) return ['Wiersz bez nagłówków — wartości ukryte']
  if (!row) return []
  return Object.entries(row || {})
    .filter(([key]) => !/(haslo|password|token|secret)/i.test(key))
    .map(([key, value]) => `${key}: ${value == null ? '' : String(value)}`)
}
