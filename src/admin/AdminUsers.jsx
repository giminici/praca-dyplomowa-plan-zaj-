import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api';
import '../App.css';

const roleLabels = {
  admin: 'Administrator',
  administrator: 'Administrator',
  planista: 'Planista',
  student: 'Student',
  wykladowca: 'Wykładowca',
  dyrektor: 'Dyrektor',
  'pracownik dziekanatu': 'Pracownik dziekanatu',
};

const permissionLabels = {
  users: 'Zarządzanie użytkownikami',
  students: 'Zarządzanie studentami',
  lecturers: 'Zarządzanie wykładowcami',
  subjects: 'Zarządzanie przedmiotami',
  classes: 'Zarządzanie zajęciami',
  rooms: 'Zarządzanie salami',
  groups: 'Zarządzanie grupami',
  reports: 'Raporty i eksport',
};

const defaultRolePermissions = {
  administrator: Object.keys(permissionLabels),
  planista: ['classes', 'rooms', 'groups', 'reports'],
  dyrektor: Object.keys(permissionLabels),
  'pracownik dziekanatu': ['students', 'lecturers', 'subjects', 'classes', 'rooms', 'groups', 'reports'],
};

const normalizeRole = (role) => {
  const normalized = String(role || '').trim().toLocaleLowerCase('pl-PL');
  if (['pracownik_dziekanatu', 'pracownik-dziekanatu'].includes(normalized)) {
    return 'pracownik dziekanatu';
  }
  return normalized === 'admin' ? 'administrator' : normalized;
};

const getRoleOptions = (user) => {
  const currentRole = normalizeRole(user.role);
  return [...new Set([
    'administrator',
    'planista',
    'dyrektor',
    'pracownik dziekanatu',
    user.studentId ? 'student' : '',
    user.lecturerId ? 'wykladowca' : '',
    currentRole,
  ])].filter(Boolean);
};

function AdminUserEditView({ user, form, setForm, onSubmit, onCancel, saving, error, notice }) {
  const roleOptions = getRoleOptions(user);
  const linkedProfiles = [
    user.studentId ? `Student #${user.studentId}` : '',
    user.lecturerId ? `Wykładowca #${user.lecturerId}` : '',
  ].filter(Boolean);

  return (
    <div className="student-menu-page admin-users-page">
      <section className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">Zarządzanie użytkownikami</div>
            <h1>Edytuj konto użytkownika</h1>
            <p className="plan-subtitle">
              {user.login}{linkedProfiles.length > 0 ? ` · ${linkedProfiles.join(' · ')}` : ''}
            </p>
          </div>
          <button type="button" className="card-back-button" onClick={onCancel}>
            Powrót do listy kont
          </button>
        </div>

        {error && <p className="error-message" role="alert">{error}</p>}
        {notice && <p className="admin-publication-status" role="status">{notice}</p>}

        <form className="admin-user-form" onSubmit={onSubmit}>
          <h2>Dane logowania</h2>
          <div className="admin-user-form-fields">
            <label>
              Login
              <input
                type="text"
                value={form.login}
                onChange={(event) => setForm({ ...form, login: event.target.value })}
                maxLength={50}
                autoComplete="username"
                required
              />
            </label>
            <label>
              Rola
              <select
                value={form.role}
                onChange={(event) => setForm({
                  ...form,
                  role: event.target.value,
                  permissions: defaultRolePermissions[event.target.value] || [],
                })}
                disabled={roleOptions.length === 1 || user.isCurrentUser}
              >
                {roleOptions.map((role) => (
                  <option key={role} value={role}>{roleLabels[role] || role}</option>
                ))}
              </select>
            </label>
            <label>
              Nowe hasło (opcjonalnie, maks. 72 bajty UTF-8)
              <input
                type="password"
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
                minLength={8}
                maxLength={72}
                autoComplete="new-password"
              />
            </label>
          </div>
          {form.role !== 'student' && (
            <fieldset className="admin-role-permissions">
              <legend>Uprawnienia roli</legend>
              {Object.entries(permissionLabels).map(([permission, label]) => (
                <label key={permission}>
                  <input
                    type="checkbox"
                    checked={form.permissions.includes(permission)}
                    onChange={(event) => setForm({
                      ...form,
                      permissions: event.target.checked
                        ? [...form.permissions, permission]
                        : form.permissions.filter((item) => item !== permission),
                    })}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
          )}
          <div className="admin-user-form-actions">
            <button type="submit" disabled={saving}>{saving ? 'Zapisywanie…' : 'Zapisz zmiany'}</button>
            <button type="button" className="admin-secondary-button" onClick={onCancel} disabled={saving}>
              Anuluj
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function AdminUsers({ onBack }) {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingUser, setEditingUser] = useState(null);
  const [editForm, setEditForm] = useState({ login: '', role: '', password: '', permissions: [] });
  const [newForm, setNewForm] = useState({
    login: '',
    role: 'planista',
    password: '',
    permissions: ['classes', 'rooms', 'groups', 'reports'],
  });

  const loadUsers = useCallback(async () => {
    try {
      const result = await apiFetch('/auth/users');
      setError('');
      setUsers(result);
    } catch (loadError) {
      setError(loadError.message);
      throw loadError;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiFetch('/auth/users')
      .then((result) => {
        if (!active) return;
        setUsers(result);
        setLoading(false);
      })
      .catch((loadError) => {
        if (!active) return;
        setError(loadError.message);
        setLoading(false);
        console.error('Nie udało się pobrać kont użytkowników:', loadError);
      });
    return () => {
      active = false;
    };
  }, []);

  const createUser = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiFetch('/auth/users', {
        method: 'POST',
        body: JSON.stringify(newForm),
      });
      setNewForm({
        login: '',
        role: 'planista',
        password: '',
        permissions: ['classes', 'rooms', 'groups', 'reports'],
      });
      setNotice('Dodano konto.');
      await loadUsers();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const startEditing = (user) => {
    setEditingUser(user);
    const role = normalizeRole(user.role);
    setEditForm({
      login: user.login || '',
      role,
      password: '',
      permissions: role === 'student' || !Array.isArray(user.permissions) ? [] : user.permissions,
    });
    setError('');
    setNotice('');
  };

  const saveUser = async (event) => {
    event.preventDefault();
    if (!editingUser) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/auth/users/${editingUser.id}`, {
        method: 'PUT',
        body: JSON.stringify(editForm),
      });
      setEditingUser(null);
      setNotice('Zapisano zmiany konta.');
      await loadUsers();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteUser = async (user) => {
    const confirmed = window.confirm(
      `Usunąć konto „${user.login}”? Profil studenta lub wykładowcy pozostanie w systemie, ale zostanie odłączony od konta.`
    );
    if (!confirmed) return;

    setSaving(true);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/auth/users/${user.id}`, { method: 'DELETE' });
      if (editingUser?.id === user.id) setEditingUser(null);
      setNotice('Usunięto konto użytkownika.');
      await loadUsers();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setSaving(false);
    }
  };

  if (editingUser) {
    return (
      <AdminUserEditView
        user={editingUser}
        form={editForm}
        setForm={setEditForm}
        onSubmit={saveUser}
        onCancel={() => {
          setEditingUser(null);
          setError('');
          setNotice('');
        }}
        saving={saving}
        error={error}
        notice={notice}
      />
    );
  }

  return (
    <div className="student-menu-page admin-users-page">
      <section className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">Administracja</div>
            <h1>Zarządzanie użytkownikami</h1>
            <p className="plan-subtitle">
              Konta studentów i wykładowców są tworzone razem z ich danymi podstawowymi w odpowiednich sekcjach panelu.
            </p>
          </div>
          <button type="button" className="card-back-button" onClick={onBack}>Powrót do pulpitu</button>
        </div>

        {error && <p className="error-message" role="alert">{error}</p>}
        {notice && <p className="admin-publication-status" role="status">{notice}</p>}

        <form className="admin-user-form" onSubmit={createUser}>
          <h2>Dodaj nowe konto użytkownika</h2>
          <div className="admin-user-form-fields">
            <label>
              Login
              <input
                type="text"
                value={newForm.login}
                onChange={(event) => setNewForm({ ...newForm, login: event.target.value })}
                maxLength={50}
                autoComplete="username"
                required
              />
            </label>
            <label>
              Rola
              <select
                value={newForm.role}
                onChange={(event) => setNewForm({
                  ...newForm,
                  role: event.target.value,
                  permissions: defaultRolePermissions[event.target.value] || [],
                })}
              >
                <option value="planista">Planista</option>
                <option value="administrator">Administrator</option>
                <option value="dyrektor">Dyrektor</option>
                <option value="pracownik dziekanatu">Pracownik dziekanatu</option>
              </select>
            </label>
            <label>
              Hasło początkowe (maks. 72 bajty UTF-8)
              <input
                type="password"
                value={newForm.password}
                onChange={(event) => setNewForm({ ...newForm, password: event.target.value })}
                minLength={8}
                maxLength={72}
                autoComplete="new-password"
                required
              />
            </label>
          </div>
          <fieldset className="admin-role-permissions">
            <legend>Uprawnienia roli</legend>
            {Object.entries(permissionLabels).map(([permission, label]) => (
              <label key={permission}>
                <input
                  type="checkbox"
                  checked={newForm.permissions.includes(permission)}
                  onChange={(event) => setNewForm({
                    ...newForm,
                    permissions: event.target.checked
                      ? [...newForm.permissions, permission]
                      : newForm.permissions.filter((item) => item !== permission),
                  })}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={saving}>{saving ? 'Zapisywanie…' : 'Dodaj konto'}</button>
        </form>

        <section>
          <h2>Konta użytkowników</h2>
          {loading && <p>Ładowanie kont…</p>}
          {!loading && !error && users.length === 0 && <p>Nie znaleziono kont użytkowników.</p>}
          {!loading && users.length > 0 && (
            <div className="admin-table-wrapper">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Login</th>
                    <th>Rola</th>
                    <th>Powiązany profil</th>
                    <th>Akcje</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td>{user.id}</td>
                      <td>{user.login}</td>
                      <td>{roleLabels[normalizeRole(user.role)] || user.role}</td>
                      <td>
                        {[
                          user.studentId ? `Student #${user.studentId}` : '',
                          user.lecturerId ? `Wykładowca #${user.lecturerId}` : '',
                        ].filter(Boolean).join(' · ') || 'Brak profilu'}
                      </td>
                      <td className="admin-user-row-actions">
                        <button type="button" onClick={() => startEditing(user)} disabled={saving}>Edytuj</button>
                        <button
                          type="button"
                          className="admin-danger-button"
                          onClick={() => deleteUser(user)}
                          disabled={saving || user.isCurrentUser}
                          title={user.isCurrentUser ? 'Nie można usunąć własnego konta' : 'Usuń konto'}
                        >
                          Usuń konto
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </section>
    </div>
  );
}

export default AdminUsers;
