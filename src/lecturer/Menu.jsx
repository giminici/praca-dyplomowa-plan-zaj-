import { useState } from 'react';
import ViewPlan from './view_plan';
import Availability from './Availability';
import ViewPersonalData from './view_personal_data';
import { useBrowserHistoryView } from '../browserNavigation.js';

function LecturerMenu({ user, onLogout }) {
  const [activeView, setActiveView] = useBrowserHistoryView('lecturer');
  const [fontScale, setFontScale] = useState(100);
  const [contrast, setContrast] = useState(100);

  const pageStyle = {
    fontSize: `${fontScale}%`,
    filter: `contrast(${contrast}%)`,
  };

  if (activeView === 'viewPlan') {
    return <ViewPlan user={user} />;
  }

  if (activeView === 'availability') {
    return <Availability user={user} />;
  }

  if (activeView === 'personalData') {
    return <ViewPersonalData user={user} />;
  }

  return (
    <div className="student-menu-page" style={pageStyle}>
      <div className="student-menu-header">
        <div className="student-menu-user">
          <div>
            <strong>Menu wykładowcy</strong>
            <div className="student-menu-user-info">Jesteś zalogowany jako {user?.login || 'wykładowca'}</div>
          </div>
        </div>
        <div className="student-menu-accessibility">
          <button type="button" aria-label="Zwiększ rozmiar tekstu" onClick={() => setFontScale((value) => Math.min(value + 10, 160))}>
            A+
          </button>
          <button type="button" aria-label="Zmniejsz rozmiar tekstu" onClick={() => setFontScale((value) => Math.max(value - 10, 80))}>
            A-
          </button>
          <button type="button" aria-label="Zwiększ kontrast" onClick={() => setContrast((value) => Math.min(value + 15, 200))}>
            K+
          </button>
          <button type="button" aria-label="Zmniejsz kontrast" onClick={() => setContrast((value) => Math.max(value - 15, 80))}>
            K-
          </button>
        </div>
      </div>
      <div className="student-menu-panel">
        <button type="button" onClick={() => setActiveView('personalData')} title="Wyświetl swoje dane">
          Moje dane
        </button>
        <button type="button" onClick={() => setActiveView('viewPlan')} title="Wyświetl plan prowadzonych przez siebie zajęć">
          Wyświetl mój plan
        </button>
        <button type="button" onClick={() => setActiveView('availability')} title="Zgłoś swoją dostępność planiście poprzez zaznaczenie segmentów godzinowych">
          Zgłoś dostępność
        </button>
        <button type="button" onClick={onLogout}>
          Wyloguj się
        </button>
      </div>
    </div>
  );
}

export default LecturerMenu;