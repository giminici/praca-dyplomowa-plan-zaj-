export const API_URL = '/api';
export function getApiUrl(endpoint) {
  return `${API_URL}${endpoint}`;
}
const tabIdStorageKey = 'planner_tab_id';

const getTabSessionStorage = () => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const getTabId = (storage) => {
  if (!storage) return null;
  const existingId = storage.getItem(tabIdStorageKey);
  if (existingId) return existingId;

  const cryptoApi = window.crypto;
  let tabId = cryptoApi?.randomUUID?.();
  if (!tabId && cryptoApi?.getRandomValues) {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    tabId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  if (!tabId) {
    throw new Error('Nie można utworzyć osobnej sesji dla tego okna przeglądarki.');
  }
  storage.setItem(tabIdStorageKey, tabId);
  return tabId;
};

export async function apiFetch(endpoint, options = {}) {
  const isSessionRelease = endpoint === '/auth/session/release';
  const { responseType = 'json', ...fetchOptions } = options;
  const tabSessionStorage = getTabSessionStorage();
  const tabId = getTabId(tabSessionStorage);

  try {
    const response = await fetch(getApiUrl(endpoint), {
      ...fetchOptions,
      headers: {
        'Content-Type': 'application/json',
        ...(fetchOptions.headers || {}),
        'X-Session-Mode': 'tab',
        ...(tabId ? { 'X-Session-Id': tabId } : {}),
      },
    });

    if (!response.ok) {
      let message = '';
      let errorData = null;
      try {
        errorData = await response.json();
        message = errorData.error || errorData.message || '';
      } catch {
        // Non-JSON error responses use the HTTP status fallback below.
      }
      if (response.status === 404
        && message.toLocaleLowerCase('pl-PL') === 'nie znaleziono zasobu'
        && /^\/plan\/\d+\/details$/.test(endpoint)) {
        message = 'Serwer nie obsługuje zbiorczej edycji zajęć. Wdróż aktualny backend/routes/plan.js i uruchom ponownie backend.';
      }
      const conflicts = Array.isArray(errorData?.conflicts) ? errorData.conflicts : [];
      if (conflicts.length > 0) {
        const conflictDetails = conflicts.map((conflict) => {
          const name = conflict.name || 'Zajęcia bez nazwy';
          const schedule = [conflict.day, conflict.time].filter(Boolean).join(', ');
          const semesters = Array.isArray(conflict.semesters) && conflict.semesters.length > 0
            ? `semestr ${conflict.semesters.join(', ')}`
            : '';
          const resources = Array.isArray(conflict.resources) && conflict.resources.length > 0
            ? `wspólny zasób: ${conflict.resources.join(', ')}`
            : '';
          const context = [schedule, semesters, resources].filter(Boolean).join('; ');
          return `• ${name}${context ? ` — ${context}` : ''}`;
        });
        message = `${message || 'Wykryto kolizję w planie.'}\nSzczegóły kolizji:\n${conflictDetails.join('\n')}`;
      }
      const error = new Error(message ? `${message} (HTTP ${response.status})` : `Błąd HTTP: ${response.status}`);
      error.status = response.status;
      error.details = errorData;
      throw error;
    }

    const data = responseType === 'blob'
      ? await response.blob()
      : await response.json();

    if (responseType !== 'blob' && data && typeof data === 'object') {
      Object.defineProperties(data, {
        ok: { value: response.ok, enumerable: false },
        status: { value: response.status, enumerable: false },
        json: { value: async () => data, enumerable: false },
      });
    }

    return data;
  } finally {
    if (isSessionRelease) tabSessionStorage?.removeItem(tabIdStorageKey);
  }
}