const app = document.querySelector('#app')
const state = { user: null }
const apiBase = ''

function normalizeRole(value) {
  return value?.toString().toLowerCase().trim() || ''
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character])
}

function renderStart() {
  app.innerHTML = `
    <div class="main">
      <h1>Aplikacja do układania planów zajęć</h1>
      <button class="button" data-action="guest" title="Wyświetl plany zajęć">Zobacz podgląd planu</button>
      <button class="button" data-action="login" title="Zaloguj się do aplikacji">Przejdź do logowania</button>
    </div>`
}

function renderLogin() {
  app.innerHTML = `
    <div class="page form-wrap"><span class="eyebrow">bezpieczny dostęp</span><h1>Logowanie</h1>
      <form class="form" id="loginForm"><label>Nazwa użytkownika<input name="username" type="text" autocomplete="username" required /></label><label>Hasło<input name="password" type="password" autocomplete="current-password" required /></label><p class="message" id="message"></p><button class="button button-primary" type="submit">Zaloguj się</button><button class="button button-secondary" type="button" data-action="back">Wróć</button></form>
    </div>`
  document.querySelector('#loginForm').addEventListener('submit', login)
}

async function login(event) {
  event.preventDefault()
  const form = new FormData(event.currentTarget)
  const message = document.querySelector('#message')
  message.textContent = 'Logowanie...'
  try {
    const response = await fetch(`${apiBase}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: form.get('username'), password: form.get('password') }) })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Nie udało się zalogować.')
    state.user = data.user
    renderDashboard()
  } catch (error) { message.textContent = error.message }
}

function renderDashboard() {
  const role = normalizeRole(state.user?.rola || state.user?.role) || 'nieznana'
  const roleLabels = { student: 'studenta', wykladowca: 'wykładowcy', planista: 'planisty', administrator: 'administratora', admin: 'administratora' }
  const views = role === 'student'
    ? [['plan', 'Wyświetl plan zajęć'], ['groups', 'Moje grupy'], ['personal', 'Dane o sobie'], ['settings', 'Ustawienia']]
    : role === 'wykladowca' || role === 'wykładowca'
      ? [['plan', 'Wyświetl mój plan'], ['availability', 'Zgłoś dostępność'], ['personal', 'Moje dane']]
      : role === 'planista'
        ? [['generator', 'Generuj plan zajęć'], ['plan', 'Ostatni plan'], ['groups', 'Skład grup']]
        : [['students', 'Studenci'], ['lecturers', 'Wykładowcy'], ['subjects', 'Przedmioty'], ['classes', 'Zajęcia'], ['rooms', 'Sale'], ['groups', 'Grupy dziekańskie']]
  app.innerHTML = `<div class="main dashboard"><div class="dashboard-header"><div><span class="eyebrow">panel ${roleLabels[role] || 'użytkownika'}</span><h1>Witaj, ${escapeHtml(state.user?.login || 'użytkowniku')}.</h1></div><button class="logout-button" data-action="logout">Wyloguj się</button></div><p class="dashboard-intro">Wybierz moduł, aby przejść dalej.</p><div class="view-grid">${views.map(([id, label]) => `<button class="view-button" data-view="${id}">${label}</button>`).join('')}</div><div id="view-content"></div></div>`
}

function renderGuest() {
  app.innerHTML = `<div class="main dashboard"><span class="eyebrow">podgląd publiczny</span><h1>Plan zajęć</h1><p class="dashboard-intro">Publiczny widok zapisanych planów.</p><div id="guest-content" class="data-panel">Ładowanie planów...</div><button class="button" data-action="back">Wróć</button></div>`
  loadGuestPlans()
}

async function loadGuestPlans() {
  const content = document.querySelector('#guest-content')
  try {
    const response = await fetch(`${apiBase}/api/plan/list`)
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Nie udało się pobrać planów.')
    const plans = Array.isArray(data) ? data : data.plans || data.data || []
    content.innerHTML = plans.length ? `<ul class="data-list">${plans.map((plan) => `<li><strong>${escapeHtml(plan.name || plan.nazwa || plan.filename || 'Zapisany plan')}</strong><span>${escapeHtml(plan.semester || plan.semestr || '')}</span></li>`).join('')}</ul>` : '<p>Brak zapisanych planów.</p>'
  } catch (error) { content.textContent = error.message }
}

function renderView(view) {
  const content = document.querySelector('#view-content')
  const labels = { plan: 'Plan zajęć', groups: 'Grupy zajęciowe', personal: 'Dane osobowe', settings: 'Ustawienia aplikacji', availability: 'Dostępność wykładowcy', generator: 'Generator planu', students: 'Zarządzanie studentami', lecturers: 'Zarządzanie wykładowcami', subjects: 'Zarządzanie przedmiotami', classes: 'Zarządzanie zajęciami', rooms: 'Zarządzanie salami' }
  const role = normalizeRole(state.user?.rola || state.user?.role)
  if (view === 'personal') {
    content.innerHTML = `<section class="data-panel"><h2>${labels[view]}</h2><dl class="profile-list"><dt>Login</dt><dd>${escapeHtml(state.user?.login || '-')}</dd><dt>Rola</dt><dd>${escapeHtml(state.user?.rola || '-')}</dd><dt>Numer ID</dt><dd>${escapeHtml(state.user?.id || '-')}</dd>${state.user?.indexNumber ? `<dt>Numer albumu</dt><dd>${escapeHtml(state.user.indexNumber)}</dd>` : ''}</dl></section>`
  } else if (view === 'settings') {
    content.innerHTML = `<section class="data-panel"><h2>${labels[view]}</h2><div class="settings-row"><button class="button" data-setting="font-up">A+</button><button class="button" data-setting="font-down">A-</button><button class="button" data-setting="contrast-up">Kontrast +</button><button class="button" data-setting="contrast-down">Kontrast -</button></div></section>`
  } else if (view === 'availability') {
    content.innerHTML = `<section class="data-panel"><h2>${labels[view]}</h2><p>Zaznacz godziny, w których możesz prowadzić zajęcia.</p><div class="availability-grid">${['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek'].map((day) => `<label><input type="checkbox" /> ${day}</label>`).join('')}</div><button class="button" data-action="save-availability">Zapisz dostępność</button></section>`
  } else if (['plan', 'groups', 'generator', 'students', 'lecturers', 'subjects', 'classes', 'rooms'].includes(view)) {
    content.innerHTML = `<section class="data-panel"><h2>${labels[view]}</h2><p class="loading">Ładowanie danych...</p></section>`
    loadViewData(view)
  } else {
    content.innerHTML = `<section class="data-panel"><h2>${labels[view] || 'Widok modułu'}</h2><p>Moduł ${escapeHtml(labels[view] || view)} jest gotowy jako kolejny ekran migracji.</p><button class="button" data-action="module-info">Otwórz moduł</button></section>`
  }
}

const apiViews = {
  students: ['/api/student', 'student'],
  lecturers: ['/api/wykladowca', 'lecturer'],
  subjects: ['/api/przedmiot', 'subject'],
  classes: ['/api/zajecia', 'class'],
  rooms: ['/api/sale', 'room'],
  groups: ['/api/grupy-dziekanskie', 'group'],
}

function getRows(data) {
  if (Array.isArray(data)) return data
  return data.students || data.lecturers || data.subjects || data.classes || data.rooms || data.groups || data.data || data.plans || []
}

function rowLabel(row, type) {
  if (type === 'student') return [row.nr_albumu, row.imie, row.nazwisko, row.login].filter(Boolean).join(' - ')
  if (type === 'lecturer') return [row.tytul_naukowy, row.imie, row.nazwisko, row.login].filter(Boolean).join(' ')
  if (type === 'subject') return [row.name, row.semestr && `semestr ${row.semestr}`, row.tryb].filter(Boolean).join(' - ')
  if (type === 'class') return [row.subjectName || row.subject_name, row.type, row.time].filter(Boolean).join(' - ')
  if (type === 'room') return [row.nazwa, row.budynek, row.limit_studentow && `limit ${row.limit_studentow}`].filter(Boolean).join(' - ')
  return row.nazwa || row.name || row.group_name || row.grupa || row.login || row.id || 'Element'
}

async function loadViewData(view) {
  const content = document.querySelector('#view-content .data-panel')
  if (!content) return
  try {
    let endpoint = apiViews[view]?.[0]
    let type = apiViews[view]?.[1]
    if (view === 'plan') {
      const role = normalizeRole(state.user?.rola || state.user?.role)
      endpoint = role === 'student' ? `/api/plan/student/${state.user.id}` : `/api/plan/lecturer/${state.user.id}`
      type = 'plan'
    } else if (view === 'groups' && normalizeRole(state.user?.rola || state.user?.role) === 'student') {
      endpoint = `/api/student/${state.user.id}/zajecia`
      type = 'group'
    }
    const response = await fetch(`${apiBase}${endpoint}`)
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.message || 'Nie udało się pobrać danych.')
    const rows = getRows(data)
    if (type === 'plan') {
      content.innerHTML = `<h2>Plan zajęć</h2>${rows.length ? `<ul class="data-list">${rows.slice(0, 30).map((row) => `<li><strong>${escapeHtml(row.subjectName || row.nazwa || row.subject || 'Zajęcia')}</strong><span>${escapeHtml([row.day, row.time, row.roomName].filter(Boolean).join(' | '))}</span></li>`).join('')}</ul>` : '<p>Brak zajęć w planie.</p>'}`
    } else {
      content.innerHTML = `<h2>${escapeHtml(document.querySelector('[data-view="' + view + '"]')?.textContent || view)}</h2>${rows.length ? `<ul class="data-list">${rows.slice(0, 50).map((row) => `<li><strong>${escapeHtml(rowLabel(row, type))}</strong><span>${escapeHtml(row.id || row.idstudent || row.idwykladowca || '')}</span></li>`).join('')}</ul>` : '<p>Brak danych do wyświetlenia.</p>'}`
    }
  } catch (error) { content.innerHTML = `<h2>Błąd ładowania</h2><p class="message">${escapeHtml(error.message)}</p>` }
}

document.addEventListener('click', (event) => {
  const action = event.target.dataset.action
  const view = event.target.dataset.view
  if (view) renderView(view)
  if (action === 'login') renderLogin()
  if (action === 'guest') renderGuest()
  if (action === 'back') renderStart()
  if (action === 'logout') { state.user = null; renderStart() }
})

renderStart()
