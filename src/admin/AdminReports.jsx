import { downloadCsvReport } from './reportExport.mjs'
import '../App.css'

export default function AdminReports({
  students,
  lecturers,
  subjects,
  classes,
  rooms,
  assignments,
  plans,
  onBack,
}) {
  const reports = [
    {
      key: 'students',
      title: 'Studenci',
      rows: students,
      headers: ['ID', 'Nr albumu', 'Login', 'Rok/semestr', 'Tryb', 'Specjalność'],
      values: (student) => [student.id, student.indexNumber, student.login, student.rok_semestr, student.tryb, student.specjalnosc],
    },
    {
      key: 'lecturers',
      title: 'Wykładowcy',
      rows: lecturers,
      headers: ['ID', 'Login', 'Imię', 'Nazwisko', 'Tytuł naukowy'],
      values: (lecturer) => [lecturer.id, lecturer.login, lecturer.firstName, lecturer.lastName, lecturer.title],
    },
    {
      key: 'subjects',
      title: 'Przedmioty',
      rows: subjects,
      headers: ['ID', 'Nazwa', 'Godziny', 'Semestr', 'Tryb', 'Wykładowca', 'Specjalność'],
      values: (subject) => [subject.id, subject.name, subject.hours, subject.semestr, subject.tryb, subject.lecturerName, subject.specjalnosc],
    },
    {
      key: 'classes',
      title: 'Zajęcia',
      rows: classes,
      headers: ['ID', 'Przedmiot', 'Typ', 'Czas', 'Wykładowca', 'Sala', 'Grupa'],
      values: (item) => [item.id, item.subjectNameForDisplay || item.subjectName, item.type, item.time, item.lecturerName, item.roomName, item.groupId],
    },
    {
      key: 'rooms',
      title: 'Sale',
      rows: rooms,
      headers: ['ID', 'Nazwa', 'Budynek', 'Limit studentów'],
      values: (room) => [room.id_sala ?? room.id, room.nazwa, room.budynek, room.limit_studentow],
    },
    {
      key: 'assignments',
      title: 'Przypisania studentów do zajęć',
      rows: assignments,
      headers: ['ID przypisania', 'ID studenta', 'Nr albumu', 'ID zajęć', 'Przedmiot'],
      values: (assignment) => {
        const student = students.find((item) => Number(item.id) === Number(assignment.student_id))
        const classItem = classes.find((item) => Number(item.id) === Number(assignment.zajecia_id))
        return [assignment.id_grupa, assignment.student_id, student?.indexNumber, assignment.zajecia_id, classItem?.subjectNameForDisplay || classItem?.subjectName]
      },
    },
    {
      key: 'plans',
      title: 'Zapisane warianty planów',
      rows: plans,
      headers: ['ID planu', 'Wariant', 'Data', 'Plan ręczny'],
      values: (plan) => [plan.planId, plan.label, plan.date, plan.manual ? 'Tak' : 'Nie'],
    },
  ]

  return (
    <div className="student-plan-card admin-reports">
      <div className="plan-header">
        <div>
          <div className="plan-label">Administracja</div>
          <h1>Raporty i eksport</h1>
          <p className="plan-subtitle">Pobierz aktualne zestawienia w formacie CSV.</p>
        </div>
        <button type="button" className="card-back-button" onClick={onBack}>Powrót do pulpitu</button>
      </div>
      <div className="admin-report-grid">
        {reports.map((report) => (
          <article className="admin-report-card" key={report.key}>
            <div>
              <h2>{report.title}</h2>
              <p>{report.rows.length} rekordów</p>
            </div>
            <button
              type="button"
              disabled={report.rows.length === 0}
              onClick={() => downloadCsvReport(
                `raport-${report.key}.csv`,
                report.headers,
                report.rows.map(report.values),
              )}
            >
              Pobierz CSV
            </button>
          </article>
        ))}
      </div>
    </div>
  )
}
