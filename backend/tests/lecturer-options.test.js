const assert = require('node:assert/strict');
const { getLecturerOptions } = require('../common/lecturer-options');

const queryable = {
  async query(sql) {
    assert.match(sql, /ORDER BY nazwisko, imie, idwykladowca/);
    return {
      rows: [
        { id: 1, imie: ' Anna ', nazwisko: ' Nowak ', tytul_naukowy: ' dr ' },
        { id: 2, imie: null, nazwisko: null, tytul_naukowy: null },
        { id: 3, imie: 'Jan', nazwisko: '', tytul_naukowy: '' },
      ],
    };
  },
};

getLecturerOptions(queryable).then((options) => {
  assert.deepEqual(options, [
    { value: 1, label: 'dr Anna Nowak', imie: 'Anna', nazwisko: 'Nowak' },
    { value: 2, label: 'Wykładowca 2', imie: '', nazwisko: '' },
    { value: 3, label: 'Jan', imie: 'Jan', nazwisko: '' },
  ]);
  console.log('Testy wspólnego formatu listy wykładowców zakończone powodzeniem.');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
