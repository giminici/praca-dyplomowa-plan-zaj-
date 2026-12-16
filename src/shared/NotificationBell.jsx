import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api'

const formatNotificationDate = (value) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('pl-PL')
}

const getPlanKeyLabel = (planKey) => {
  if (!planKey) return ''
  const [semester, specialization, studyMode] = String(planKey).split('|')
  const spec = specialization && specialization !== 'Ogólne' ? ` / ${specialization}` : ''
  const mode = studyMode ? ` (${studyMode})` : ''
  return `Semestr ${semester}${spec}${mode}`
}

function NotificationBell() {
  const [data, setData] = useState({ notifications: [], unreadCount: 0 })
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadNotifications = useCallback(async () => {
    setLoading(true)
    try {
      const result = await apiFetch('/auth/notifications')
      setData({
        notifications: Array.isArray(result?.notifications) ? result.notifications : [],
        unreadCount: Number(result?.unreadCount) || 0,
      })
      setError('')
    } catch (loadError) {
      setError(loadError.message || 'Nie udało się pobrać powiadomień.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void Promise.resolve().then(loadNotifications)
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void loadNotifications()
    }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const intervalId = window.setInterval(refresh, 30000)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.clearInterval(intervalId)
    }
  }, [loadNotifications])

  const markAsRead = async (notification) => {
    if (!notification || notification.isRead) return
    try {
      const updated = await apiFetch(`/auth/notifications/${notification.id}/read`, {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setData((current) => ({
        notifications: current.notifications.map((item) => (
          String(item.id) === String(updated.id) ? updated : item
        )),
        unreadCount: Math.max(0, current.unreadCount - 1),
      }))
    } catch (readError) {
      setError(readError.message || 'Nie udało się oznaczyć powiadomienia.')
    }
  }

  const markAllAsRead = async () => {
    try {
      await apiFetch('/auth/notifications/read-all', {
        method: 'POST',
        body: JSON.stringify({}),
      })
      setData((current) => ({
        notifications: current.notifications.map((item) => ({ ...item, isRead: true })),
        unreadCount: 0,
      }))
    } catch (readError) {
      setError(readError.message || 'Nie udało się oznaczyć powiadomień.')
    }
  }

  const unreadCount = data.unreadCount
  const notifications = useMemo(() => data.notifications || [], [data.notifications])

  return (
    <div className="notification-bell">
      <button
        type="button"
        className="notification-bell__toggle"
        onClick={() => {
          setOpen((value) => !value)
          if (!open) void loadNotifications()
        }}
        aria-expanded={open}
        aria-controls="notification-panel"
      >
        Powiadomienia
        {unreadCount > 0 && (
          <span className="notification-bell__badge" aria-label={`Nieprzeczytane: ${unreadCount}`}>
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <section id="notification-panel" className="notification-panel" aria-label="Powiadomienia">
          <div className="notification-panel__header">
            <strong>Powiadomienia</strong>
            <div className="notification-panel__actions">
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => void markAllAsRead()}
                disabled={unreadCount === 0}
              >
                Oznacz wszystkie
              </button>
              <button type="button" className="admin-secondary-button" onClick={() => setOpen(false)}>
                Zamknij
              </button>
            </div>
          </div>

          {error && <p className="form-notice form-error" role="alert">{error}</p>}
          {loading && notifications.length === 0 && <p role="status">Ładowanie powiadomień…</p>}
          {!loading && notifications.length === 0 && (
            <p className="empty-state">Brak powiadomień.</p>
          )}
          {notifications.length > 0 && (
            <ul className="notification-panel__list">
              {notifications.map((notification) => (
                <li
                  key={notification.id}
                  className={notification.isRead ? 'notification-item' : 'notification-item notification-item--unread'}
                >
                  <div className="notification-item__title">
                    <strong>{notification.title}</strong>
                    {!notification.isRead && <span className="notification-item__dot" aria-label="Nieprzeczytane" />}
                  </div>
                  <p>{notification.message}</p>
                  {notification.planKey && (
                    <span className="notification-item__scope">{getPlanKeyLabel(notification.planKey)}</span>
                  )}
                  <div className="notification-item__footer">
                    <time dateTime={notification.createdAt || undefined}>
                      {formatNotificationDate(notification.createdAt)}
                    </time>
                    {!notification.isRead && (
                      <button type="button" onClick={() => void markAsRead(notification)}>
                        Oznacz jako przeczytane
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

export default NotificationBell
