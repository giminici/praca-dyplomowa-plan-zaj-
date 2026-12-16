const firstPresent = (...values) => values.find((value) => (
  value != null && String(value).trim() !== ''
));

export const normalizeScheduleEntryForDisplay = (entry) => {
  const normalizedEntry = entry || {};
  const roomId = firstPresent(
    normalizedEntry.roomId,
    normalizedEntry.sala_id,
    normalizedEntry.room_id,
    normalizedEntry.salaId,
    normalizedEntry.id_sala,
    normalizedEntry.roomID,
    normalizedEntry.salaID,
  );
  const name = firstPresent(
    normalizedEntry.name,
    normalizedEntry.fullName,
    normalizedEntry.nameTitle,
    normalizedEntry.nazwa,
    normalizedEntry.przedmiot,
    normalizedEntry.nazwa_przedmiotu,
  ) || 'Zajęcia';
  const group = firstPresent(normalizedEntry.group, normalizedEntry.grupa, normalizedEntry.groups, normalizedEntry.grupy) || '';
  const room = firstPresent(
    normalizedEntry.room,
    normalizedEntry.sala,
    normalizedEntry.roomName,
    normalizedEntry.room_name,
    normalizedEntry.sala_nazwa,
    normalizedEntry.nazwa_sali,
    normalizedEntry.sala_name,
  ) || (roomId != null ? `Sala ${roomId}` : '');

  return {
    ...normalizedEntry,
    name: String(name),
    fullName: String(firstPresent(normalizedEntry.fullName, normalizedEntry.name, normalizedEntry.nameTitle, normalizedEntry.nazwa, normalizedEntry.przedmiot) || name),
    type: firstPresent(normalizedEntry.type, normalizedEntry.typ, normalizedEntry.zajecia_typ) || '',
    specjalnosc: firstPresent(normalizedEntry.specjalnosc, normalizedEntry.specialization) || '',
    roomId: roomId ?? normalizedEntry.roomId ?? normalizedEntry.sala_id ?? null,
    room: String(room),
    lecturer: String(firstPresent(normalizedEntry.lecturer, normalizedEntry.wykladowca, normalizedEntry.lecturerName) || ''),
    group: Array.isArray(group) ? group : String(group),
  };
};
