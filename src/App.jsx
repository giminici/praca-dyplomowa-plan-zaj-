import { useEffect, useState } from 'react'
import './App.css'
import LoginScreen from './auth/LoginScreen.jsx'
import { apiFetch } from './api'
import StudentMenu from './student/Menu.jsx'
import LecturerMenu from './lecturer/Menu.jsx'
import AdminMenu from './admin/Menu.jsx'
import PlanistMenu from './planist/Menu.jsx'
import GuestPlan from './public/GuestPlan.jsx'
import NotificationBell from './shared/NotificationBell.jsx'
import { getAppRoute, navigateToAppRoute } from './browserNavigation.js'

const ScheduleStyles = () => (
  <style>{`
    /* Poprawka wizualna dla bloków w planie zajęć.
       Zakładamy, że bloki używają jednej z poniższych klas. */
    .schedule-item, .plan-block, .schedule-entry {
      padding: 6px 8px; /* Dodaje wewnętrzny odstęp (góra/dół i lewo/prawo) */
      box-sizing: border-box; /* Zapobiega "rozpychaniu" layoutu przez padding */
      height: auto; /* Pozwala na dopasowanie wysokości do treści */
    }
  `}</style>
);

const normalizeRole = (roleValue) => {
  const normalized = roleValue?.toString?.().toLowerCase?.().trim?.()
  if (normalized === 'pracownik_dziekanatu' || normalized === 'pracownik-dziekanatu') {
    return 'pracownik dziekanatu'
  }
  return normalized || ''
}

function App() {
  const [showLogin, setShowLogin] = useState(() => getAppRoute() === '/login')
  const [user, setUser] = useState(null)
  const [showGuestPlan, setShowGuestPlan] = useState(() => getAppRoute() === '/guest')
  const [loginNotice, setLoginNotice] = useState('')
  const [restoringSession, setRestoringSession] = useState(true)

  useEffect(() => {
    if (!window.location.hash) {
      navigateToAppRoute('/', { replace: true })
    }

    const syncRootScreen = () => {
      const route = getAppRoute()
      setShowLogin(route === '/login')
      setShowGuestPlan(route === '/guest')
    }

    window.addEventListener('popstate', syncRootScreen)
    return () => window.removeEventListener('popstate', syncRootScreen)
  }, [])

  useEffect(() => {
    let active = true
    apiFetch('/auth/session')
      .then(({ user: sessionUser }) => {
        if (active && sessionUser) {
          const role = normalizeRole(sessionUser.rola ?? sessionUser.role)
          setUser({ ...sessionUser, rola: role, role })
        }
      })
      .catch((error) => {
        if (!error.message.includes('(HTTP 401)')) {
          console.error('Nie udało się odtworzyć sesji:', error)
          if (active) {
            const notice = error.message.includes('(HTTP 404)')
              ? 'Backend na serwerze nie obsługuje sprawdzania zapisanej sesji. Wgraj aktualny backend/routes/auth.js i uruchom ponownie backend.'
              : error.message.replace(/\s*\(HTTP \d+\)$/, '') || 'Nie udało się sprawdzić zapisanej sesji.'
            setLoginNotice(notice)
            navigateToAppRoute('/login', { replace: true })
            setShowLogin(true)
          }
        }
      })
      .finally(() => {
        if (active) setRestoringSession(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!user) return undefined

    let lastActivityAt = Date.now()
    const markActivity = () => {
      lastActivityAt = Date.now()
    }
    const heartbeat = async () => {
      if (Date.now() - lastActivityAt >= 40000) return
      try {
        await apiFetch('/auth/session/heartbeat', {
          method: 'POST',
          body: JSON.stringify({}),
        })
      } catch (error) {
        if (error.message.includes('(HTTP 401)') || error.message.includes('(HTTP 409)')) {
          navigateToAppRoute('/login')
          setUser(null)
          setLoginNotice('Sesja wygasła. Zaloguj się ponownie.')
          setShowLogin(true)
        } else {
          console.error('Nie udało się odświeżyć sesji:', error)
        }
      }
    }

    const activityEvents = ['keydown', 'pointerdown', 'scroll', 'touchstart']
    activityEvents.forEach((eventName) => {
      window.addEventListener(eventName, markActivity, { passive: true })
    })
    const intervalId = window.setInterval(heartbeat, 20000)
    return () => {
      window.clearInterval(intervalId)
      activityEvents.forEach((eventName) => {
        window.removeEventListener(eventName, markActivity)
      })
    }
  }, [user])

  const handleLogin = (userData) => {
    const rawRole = userData?.rola ?? userData?.role ?? ''
    let normalizedRole = normalizeRole(rawRole)
    const login = userData?.login?.toString?.().toLowerCase?.().trim?.() || ''

    if (!normalizedRole && login.includes('admin')) {
      normalizedRole = 'administrator'
    }
    if (!normalizedRole && login.includes('plan')) {
      normalizedRole = 'planista'
    }

    const normalizedUser = {
      ...userData,
      rola: normalizedRole,
      role: normalizedRole,
      login: userData?.login?.toString?.().trim?.() || login || '',
    }

    setLoginNotice('')
    const role = roleToNavigationNamespace(normalizedRole, normalizedUser.login)
    navigateToAppRoute(role ? `/${role}` : '/', { replace: true })
    setUser(normalizedUser)
    setShowLogin(false)
    setShowGuestPlan(false)
  }

  const handleLogout = () => {
    navigateToAppRoute('/', { replace: true })
    setUser(null)
    setShowLogin(false)
    setShowGuestPlan(false)
    apiFetch('/auth/session/release', {
      method: 'POST',
      body: JSON.stringify({}),
    }).catch((error) => {
      console.error('Nie udało się zwolnić sesji:', error)
      setLoginNotice('Nie udało się od razu zwolnić sesji. Spróbuj ponownie za chwilę.')
    })
  }

  if (restoringSession) {
    return <div className="main" role="status">Sprawdzanie sesji...</div>
  }

  if (user) {
    const userRole = normalizeRole(user.rola ?? user.role)
    const userLogin = user.login?.toString?.().toLowerCase?.().trim?.() || ''

    const roleToMenuMap = {
      student: StudentMenu,
      wykladowca: LecturerMenu,
      wykładowca: LecturerMenu,
      planista: PlanistMenu,
      dyrektor: AdminMenu,
      'pracownik dziekanatu': AdminMenu,
      admin: AdminMenu,
      administrator: AdminMenu,
    };

    const MenuComponent = roleToMenuMap[userRole] || (userRole.includes('admin') ? AdminMenu : null) || (userLogin.includes('admin') ? AdminMenu : null)

    if (MenuComponent) {
      return (
        <>
          <ScheduleStyles />
          <NotificationBell />
          <MenuComponent
            user={user}
            onLogout={handleLogout}
          />
        </>
      );
    }
    
    // Fallback dla zalogowanego użytkownika z nierozpoznaną rolą.
    return (
      <div className="main">
        <ScheduleStyles />
        <h1>Zalogowano jako {user.login}</h1>
        <p>
          Twoja rola "{user.rola}" nie jest obecnie obsługiwana. Skontaktuj się z
          administratorem systemu.
        </p>
        <button type="button" onClick={handleLogout}>
          Wyloguj się
        </button>
      </div>
    )
  }

  if (showGuestPlan) {
    return (
      <>
        <ScheduleStyles />
        <GuestPlan />
      </>
    );
  }

  if (showLogin) {
    return (
      <>
        <LoginScreen
          onLogin={handleLogin}
          initialMessage={loginNotice}
        />
      </>
    )
  }

  return (
    <div className="main start-screen">
      <h1>Aplikacja do układania planów zajęć</h1>
      <button type="button" onClick={() => {
        navigateToAppRoute('/guest')
        setShowGuestPlan(true)
      }} title="Wyświetl plany zajęć">
        Zobacz podgląd planu
      </button>
      <button type="button" onClick={() => {
        navigateToAppRoute('/login')
        setShowLogin(true)
      }} title="Zaloguj się do aplikacji">
        Przejdź do logowania
      </button>
    </div>
  )
}

function roleToNavigationNamespace(role, login = '') {
  const namespaces = {
    student: 'student',
    wykladowca: 'lecturer',
    wykładowca: 'lecturer',
    planista: 'planist',
    dyrektor: 'admin',
    'pracownik dziekanatu': 'admin',
    admin: 'admin',
    administrator: 'admin',
  }
  return namespaces[role] || (role.includes('admin') || login.includes('admin') ? 'admin' : '')
}

export default App
