const getLecturerOptions = async (queryable) => {
  const result = await queryable.query(
    `SELECT idwykladowca AS id, imie, nazwisko, tytul_naukowy
     FROM wykladowca
     ORDER BY nazwisko, imie, idwykladowca`
  );
  return result.rows.map((lecturer) => {
    const firstName = String(lecturer.imie || '').trim();
    const lastName = String(lecturer.nazwisko || '').trim();
    const title = String(lecturer.tytul_naukowy || '').trim();
    const fullName = [title, firstName, lastName].filter(Boolean).join(' ');
    return {
      value: lecturer.id,
      label: fullName || `Wykładowca ${lecturer.id}`,
      imie: firstName,
      nazwisko: lastName,
    };
  });
};

module.exports = { getLecturerOptions };
