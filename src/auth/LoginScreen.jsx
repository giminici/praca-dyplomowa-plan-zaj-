import { useState } from 'react'
import { apiFetch } from '../api'

function LoginScreen({ onLogin, initialMessage = '' }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState(initialMessage)
  const [loading, setLoading] = useState(false)
  const [loggedIn, setLoggedIn] = useState(false)

  const normalizeRole = (roleValue) => {
    const normalized = roleValue?.toString?.().toLowerCase?.().trim?.()
    if (normalized === 'pracownik_dziekanatu' || normalized === 'pracownik-dziekanatu') {
      return 'pracownik dziekanatu'
    }
    return normalized || ''
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setMessage('')

    if (!username.trim() || !password.trim()) {
      setMessage('Wypełnij wszystkie pola.')
      return
    }

    setLoading(true)

    try {
      const data = await apiFetch('/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username, password }),
      })

      setMessage('')
      const user = data.user
      const normalizedRole = normalizeRole(user?.rola ?? user?.role)
      const normalizedUser = {
        ...user,
        rola: normalizedRole,
        role: normalizedRole,
        login: user?.login?.toString?.().trim?.() || username,
      }
      setLoggedIn(true)
      setMessage(`Zalogowano jako ${normalizedUser.login}`)
      if (typeof onLogin === 'function') {
        onLogin(normalizedUser)
      }
      setTimeout(() => {
        if (typeof onLogin === 'function') {
          onLogin(normalizedUser)
        }
      }, 0)
    } catch (error) {
      setLoggedIn(false)
      setMessage(error.status === 401
        ? 'Nieprawidłowy login lub hasło. Sprawdź dane i spróbuj ponownie.'
        : error.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-screen">
      <h1>Logowanie</h1>
      <form className="login-form" onSubmit={handleSubmit}>
        <label>
          Nazwa użytkownika
          <input
            type="text"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="admin"
            autoComplete="username"
          />
        </label>

        <label>
          Hasło
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="••••••••"
            autoComplete="current-password"
          />
        </label>

        <button type="submit" disabled={loading}>
          {loading ? 'Logowanie...' : 'Zaloguj się'}
        </button>
      </form>

      {message && (
        <p className={`login-message ${loggedIn ? 'success' : 'error'}`}>
          {message}
        </p>
      )}

    </div>
  )
}

export default LoginScreen
