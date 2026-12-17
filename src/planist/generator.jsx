import { apiFetch } from '../api';
import { useState, useEffect, useMemo, useRef } from 'react'
import GenerationProgress from './GenerationProgress.jsx';
import { createGenerationId, useGenerationProgress } from './useGenerationProgress.js';
import { getOptimizationStatusLabel } from './optimizationStatus.js';
import { courseMatchesSemesterOption } from './generatorSelection.js';
import {
  aggregateObjectiveReports,
  describeObjectiveBreakdownDetail,
  getObjectiveSummary,
  reconcileOptimizationReport,
} from './objectiveReport.js';
import '../App.css'

const fullTimeWeekdays = [
  { value: 'Poniedzialek', label: 'Poniedziałek' },
  { value: 'Wtorek', label: 'Wtorek' },
  { value: 'Sroda', label: 'Środa' },
  { value: 'Czwartek', label: 'Czwartek' },
  { value: 'Piatek', label: 'Piątek' },
];

const partTimeWeekdays = [
  { value: 'Piatek', label: 'Piątek' },
  { value: 'Sobota', label: 'Sobota' },
  { value: 'Niedziela', label: 'Niedziela' },
];

const allWeekdays = [
  ...fullTimeWeekdays,
  { value: 'Sobota', label: 'Sobota' },
  { value: 'Niedziela', label: 'Niedziela' },
];

const objectiveBreakdownLabels = [
  ['lecturerPreferencePenalty', 'Preferencje prowadzącego'],
  ['preferredStartPenalty', 'Odchylenie od preferowanej godziny'],
  ['preferredDayPenalty', 'Niepreferowany dzień'],
  ['lateHourPenalty', 'Preferowana pora dnia'],
  ['windowGapPenalty', 'Okienka'],
  ['groupingBonus', 'Grupowanie zajęć (premia)'],
  ['adjacencyBonus', 'Sąsiedztwo zajęć (premia)'],
  ['unscheduledPenalty', 'Niezaplanowane zajęcia'],
  ['total', 'Łączna wartość funkcji celu'],
];

const normalizeStudyModeValue = (value) => {
  const normalized = String(value || '').trim().toUpperCase();
  if (normalized === 'NST' || normalized === 'NSTAC') return 'NSTAC';
  return 'STAC';
};

const normalizeDirectionValue = (value) => {
  const normalized = String(value || '').trim().toUpperCase();
  if (normalized === 'INF' || normalized === 'IDSI') return normalized;
  return 'INF+IDSI';
};

const resolveSubjectDirection = (subject) => {
  if (!subject) return 'INF+IDSI';
  if (subject.kierunek) return normalizeDirectionValue(subject.kierunek);
  // Starsze dane nie mają kolumny kierunek — dla semestru 1 kierunkiem
  // jest wtedy specjalność INF/IDSI, a pozostałe przedmioty są wspólne.
  const specialization = String(subject.specjalnosc || '').trim().toUpperCase();
  if (specialization === 'INF' || specialization === 'IDSI') return specialization;
  return 'INF+IDSI';
};

const subjectMatchesDirection = (subject, direction) => {
  if (!direction || direction === 'all') return true;
  const subjectDirection = resolveSubjectDirection(subject);
  return subjectDirection === 'INF+IDSI' || subjectDirection === direction;
};

const directionFilterOptions = [
  { value: 'all', label: 'Wszystkie kierunki' },
  { value: 'INF', label: 'Informatyka (INF)' },
  { value: 'IDSI', label: 'Inteligentne systemy (IDSI)' },
];

const normalizeSpecializationValue = (value) => String(value || '')
  .trim()
  .replace(/\s+/g, '')
  .replace(/\+\s*/g, '+')
  .replace(/^\+|\+$/g, '');

const isGeneralSpecialization = (value) => {
  const normalized = String(value || '').trim().toLowerCase().replace(/\s+/g, '');
  return normalized === '' || normalized === 'ogólne' || normalized === 'ogolne';
};

const specializationMatchesFilter = (itemSpec, filterSpec) => {
  const normalizedFilter = normalizeSpecializationValue(filterSpec);
  const normalizedItem = normalizeSpecializationValue(itemSpec);

  if (!normalizedFilter || normalizedFilter.toLowerCase() === 'all' || normalizedFilter.toLowerCase() === 'wszystkie') {
    return true;
  }

  if (normalizedFilter.toLowerCase() === 'ogolne' || normalizedFilter.toLowerCase() === 'ogólne') {
    return isGeneralSpecialization(normalizedItem);
  }

  if (isGeneralSpecialization(normalizedItem)) {
    return true;
  }

  const filterParts = new Set(normalizedFilter.split('+').filter(Boolean));
  const itemParts = normalizedItem.split('+').filter(Boolean);
  return itemParts.every((part) => filterParts.has(part));
};

const normalizeSelectedSemesterArray = (items, studyMode) => {
  const normalizeSelectedSemesterValue = (value) => {
    if (!value) return null;
    const [semRaw = '', trybRaw = '', specRaw = ''] = String(value).split('|');
    const sem = normalizeSemesterValue(semRaw);
    if (!sem) return null;
    const tryb = normalizeStudyModeValue(trybRaw || studyMode);
    const spec = normalizeSpecializationValue(specRaw);
    return spec ? `${sem}|${tryb}|${spec}` : `${sem}|${tryb}`;
  };

  return Array.isArray(items)
    ? items.map(normalizeSelectedSemesterValue).filter(Boolean)
    : [];
};

const getSemesterNumbers = (s) => {
  if (s == null) return [];
  let str = String(s).trim().toLowerCase();

  const romanMap = {
    'i': '1', 'ii': '2', 'iii': '3', 'iv': '4', 'v': '5',
    'vi': '6', 'vii': '7', 'viii': '8', 'ix': '9', 'x': '10'
  };
  const semesterRegex = /(\d+|i{1,3}|iv|v|vi|vii|viii|ix|x)/g;
  const yearSemesterMatch = str.match(/^(?:semestr\s*)?(\d+|i{1,3}|iv|v|vi|vii|viii|ix|x)\s*\/\s*(\d+|i{1,3}|iv|v|vi|vii|viii|ix|x)$/i);
  if (yearSemesterMatch) {
    const semester = romanMap[yearSemesterMatch[2]] || yearSemesterMatch[2];
    if (Number(semester) > 0 && Number(semester) <= 12) {
      return [String(semester)];
    }
  }

  // Case 2: String contains "rok" but not "semestr". Ambiguous, ignore.
  if (str.includes('rok') && !/semestr|sem\./.test(str)) {
    return [];
  }

  // Case 3: String contains "semestr". Remove any "rok" declarations from it.
  if (/semestr|sem\./.test(str)) {
    str = str.replace(/rok\s*(\d+|i{1,3}|iv|v|vi|vii|viii|ix|x)/g, '');
  }
  
  const matches = str.match(semesterRegex);

  if (!matches) return [];

  const semesterNumbers = matches.map(match => {
    if (romanMap[match]) {
      return romanMap[match];
    }
    const num = Number(match);
    if (num > 0 && num <= 12) {
      return String(num);
    }
    return null;
  }).filter(Boolean);

  return [...new Set(semesterNumbers)];
};

const normalizeSemesterValue = (value) => {
  if (value == null) return '';
  const str = String(value).trim().toLowerCase();
  if (!str) return '';
  if (str.startsWith('semestr')) {
    return str.replace(/^semestr\s*/, '').trim();
  }
  return str.replace(/\s+/g, '');
};

const matchesSemesterFilter = (subjectSemester, filterSemester) => {
  const subjectValue = normalizeSemesterValue(subjectSemester);
  const filterValue = normalizeSemesterValue(filterSemester);

  if (!subjectValue || !filterValue) return false;

  const subjectSemesters = getSemesterNumbers(subjectSemester);
  const filterSemesters = getSemesterNumbers(filterSemester);

  if (subjectSemesters.length > 0 && filterSemesters.length > 0) {
    return subjectSemesters.some(sem => filterSemesters.includes(sem));
  }

  return subjectValue === filterValue;
};

const GENERATOR_OPTION_PAGE_SIZE = 8;

function GeneratorOptionList({ items, selectedIds, onToggle, page, onPageChange }) {
  const pageCount = Math.max(1, Math.ceil(items.length / GENERATOR_OPTION_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleItems = items.slice(
    currentPage * GENERATOR_OPTION_PAGE_SIZE,
    (currentPage + 1) * GENERATOR_OPTION_PAGE_SIZE,
  );

  return (
    <div className="generator-option-picker">
      {visibleItems.length > 0 ? (
        <ul className="generator-option-list">
          {visibleItems.map((option) => {
            const id = Number(option.value);
            return (
              <li key={option.value}>
                <label>
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(id)}
                    onChange={() => onToggle(id)}
                  />
                  <span>{option.label}</span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="generator-option-empty">Brak wyników dla podanego filtra.</p>
      )}
      {pageCount > 1 && (
        <nav className="generator-option-pagination" aria-label="Stronicowanie listy">
          <button type="button" onClick={() => onPageChange(currentPage - 1)} disabled={currentPage === 0}>
            Poprzednia
          </button>
          <span aria-live="polite">
            Strona {currentPage + 1} z {pageCount}
          </span>
          <button
            type="button"
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage === pageCount - 1}
          >
            Następna
          </button>
        </nav>
      )}
    </div>
  );
}


export default function Generator({ onGenerate }) {
  const [selectedDays, setSelectedDays] = useState([])

  const [expandedSemesters, setExpandedSemesters] = useState({});
  const [subjectOptions, setSubjectOptions] = useState([]);
  const [lecturerOptions, setLecturerOptions] = useState([]);
  const [roomOptions, setRoomOptions] = useState([]);

  const [subjectSearch, setSubjectSearch] = useState('');
  const [lecturerSearch, setLecturerSearch] = useState('');
  const [roomSearch, setRoomSearch] = useState('');
  const [subjectPage, setSubjectPage] = useState(0);
  const [lecturerPage, setLecturerPage] = useState(0);
  const [roomPage, setRoomPage] = useState(0);

  const [selectedSubjectIds, setSelectedSubjectIds] = useState([])
  const [selectedLecturerIds, setSelectedLecturerIds] = useState([])
  const [selectedRoomIds, setSelectedRoomIds] = useState([])
  const [manuallySelectedLecturerIds, setManuallySelectedLecturerIds] = useState([])
  const [manuallySelectedRoomIds, setManuallySelectedRoomIds] = useState([])
  const [excludedAssignedLecturerIds, setExcludedAssignedLecturerIds] = useState([])
  const [excludedAssignedRoomIds, setExcludedAssignedRoomIds] = useState([])
  const [studyMode, setStudyMode] = useState('STAC');
  const [directionFilter, setDirectionFilter] = useState('all');

  const [maxWindowMinutes, setMaxWindowMinutes] = useState('120')
  const [windowLimitEnabled, setWindowLimitEnabled] = useState(true)
  const [preferredTimeStart, setPreferredTimeStart] = useState('')
  const [preferredTimeEnd, setPreferredTimeEnd] = useState('')
  const [preferredTimeEnabled, setPreferredTimeEnabled] = useState(false)
  const [maxHour, setMaxHour] = useState(21)
  const [optimizationProfiles, setOptimizationProfiles] = useState([])
  const [selectedProfile, setSelectedProfile] = useState('balanced')
  const [scenarioName, setScenarioName] = useState('')
  const [scenarioDescription, setScenarioDescription] = useState('')
  const [preferredLecturerDays, setPreferredLecturerDays] = useState([])
  const [generatorMessage, setGeneratorMessage] = useState('')
  const [generatorError, setGeneratorError] = useState('')
  const [loading, setLoading] = useState(false)
  const [generationElapsedSeconds, setGenerationElapsedSeconds] = useState(0)
  const generationStartedAtRef = useRef(null)
  const [generationProgressId, setGenerationProgressId] = useState(null);
  const [generationClientStage, setGenerationClientStage] = useState('');
  const generationProgress = useGenerationProgress('/plan/generate/progress', generationProgressId, loading);
  const [generationStats, setGenerationStats] = useState(null);
  const [showObjectiveBreakdown, setShowObjectiveBreakdown] = useState(false);
  const [slots, setSlots] = useState([]);

  useEffect(() => {
    if (!showObjectiveBreakdown) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setShowObjectiveBreakdown(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showObjectiveBreakdown]);

  useEffect(() => {
    if (!loading || generationStartedAtRef.current == null) return undefined;
    const updateElapsed = () => {
      setGenerationElapsedSeconds((performance.now() - generationStartedAtRef.current) / 1000);
    };
    updateElapsed();
    const intervalId = window.setInterval(updateElapsed, 100);
    return () => window.clearInterval(intervalId);
  }, [loading]);

  useEffect(() => {
    const loadData = async () => {
      try {
        const response = await apiFetch('/plan/options');
        if (!response.ok) {
          throw new Error('Błąd pobierania opcji dla generatora');
        }
        const options = await response.json();

        setLecturerOptions(options.lecturerOptions || []);
        setRoomOptions(options.roomOptions || []);
        setSubjectOptions(options.subjectOptions || []);

        try {
          const profilesResponse = await apiFetch('/planista/profiles');
          if (Array.isArray(profilesResponse?.profiles)) {
            setOptimizationProfiles(profilesResponse.profiles);
          }
        } catch (profileError) {
          console.error('Nie udało się pobrać profili optymalizacji:', profileError);
        }
      } catch (err) {
        console.error('Error fetching generator options:', err);
        setGeneratorError(`Nie udało się pobrać danych wykładowców, przedmiotów i zajęć. Szczegóły: ${err.message}`);
      }

      try {
        const slotsRes = await apiFetch('/slots');
        if (slotsRes.ok) {
          setSlots(await slotsRes.json());
        }
      } catch (e) {
        console.error('Could not fetch slots', e);
      }
    };

    loadData();
  }, []);

  const matchesSemesterGroup = (subject, group) => {
    const subjectMode = normalizeStudyModeValue(subject.tryb);
    const groupMode = normalizeStudyModeValue(group.tryb);
    if (subjectMode !== groupMode) {
      return false;
    }

    if (!matchesSemesterFilter(subject.semestr, group.sem)) {
      return false;
    }

    const subjectSpec = String(subject.specjalnosc || '').trim();
    const groupSpec = String(group.specjalnosc || '').trim();
    if (['1', '5'].includes(String(group.sem))) {
      return courseMatchesSemesterOption(subjectSpec, groupSpec);
    }
    if (groupSpec) {
      return specializationMatchesFilter(subjectSpec, groupSpec);
    }

    return !subjectSpec;
  };

  // Semestry wynikają wprost z wybranych przedmiotów - nie wymagają osobnego stanu ani efektu.
  const selectedSemesters = useMemo(() => Array.from(new Set((selectedSubjectIds || [])
    .map((id) => {
      const subject = (subjectOptions || []).find((option) => Number(option.value) === Number(id));
      if (!subject) return null;

      const semRaw = String(subject.semestr ?? '').trim();
      const tryb = normalizeStudyModeValue(subject.tryb);
      const spec = String(subject.specjalnosc || '').trim();

      return semRaw ? (spec ? `${semRaw}|${tryb}|${spec}` : `${semRaw}|${tryb}`) : null;
    })
    .filter(Boolean))), [selectedSubjectIds, subjectOptions]);

  const resolvedSelectedSemesters = useMemo(
    () => normalizeSelectedSemesterArray(selectedSemesters, studyMode),
    [selectedSemesters, studyMode]
  );

  const directionFilteredSubjectOptions = useMemo(
    () => subjectOptions.filter((subject) => subjectMatchesDirection(subject, directionFilter)),
    [subjectOptions, directionFilter]
  );

  const filteredSubjectOptions = useMemo(() => {
    if (!resolvedSelectedSemesters || resolvedSelectedSemesters.length === 0) {
      return directionFilteredSubjectOptions;
    }

    const filters = resolvedSelectedSemesters.map(s => {
      const [semestr, tryb, specjalnosc] = s.split('|');
      return { semestr, tryb, specjalnosc: specjalnosc || null };
    });

    return directionFilteredSubjectOptions.filter(subject => {
      const subjectValue = subject.semestr;
      if (!subjectValue) {
        return false;
      }

      return filters.some(filter => {
        if (!matchesSemesterFilter(subjectValue, filter.semestr)) {
          return false;
        }

        const subjectMode = (subject.tryb || 'STAC').toUpperCase();
        if (filter.tryb && !subjectMode.startsWith(filter.tryb)) {
          return false;
        }

        const subjectSpec = String(subject.specjalnosc || '').trim();
        const filterSpec = String(filter.specjalnosc || '').trim();
        if (getSemesterNumbers(filter.semestr).some((semester) => ['1', '5'].includes(semester))) {
          if (!courseMatchesSemesterOption(subjectSpec, filterSpec)) {
            return false;
          }
          return true;
        }
        if (filterSpec) {
          if (!specializationMatchesFilter(subjectSpec, filterSpec)) {
            return false;
          }
        }

        return true;
      });
    });
  }, [directionFilteredSubjectOptions, resolvedSelectedSemesters]);

  // Wybór przedmiotów jest zawsze zawężany do listy dostępnych opcji,
  // dzięki czemu nie trzeba synchronizować go efektem.
  const filteredSubjectIdSet = useMemo(
    () => new Set(filteredSubjectOptions.map((opt) => opt.value)),
    [filteredSubjectOptions]
  );
  const visibleSelectedSubjectIds = useMemo(
    () => selectedSubjectIds.filter((id) => filteredSubjectIdSet.has(id)),
    [selectedSubjectIds, filteredSubjectIdSet]
  );

  const searchedSubjectOptions = useMemo(() => {
    if (!subjectSearch) return filteredSubjectOptions;
    const text = subjectSearch.toLowerCase();
    return filteredSubjectOptions.filter(opt => opt.label.toLowerCase().includes(text));
  }, [filteredSubjectOptions, subjectSearch]);

  const searchedLecturerOptions = useMemo(() => {
    if (!lecturerSearch) return lecturerOptions
    const text = lecturerSearch.toLowerCase()
    return lecturerOptions.filter(opt => opt.label.toLowerCase().includes(text))
  }, [lecturerOptions, lecturerSearch]);

  const searchedRoomOptions = useMemo(() => {
    if (!roomSearch) return roomOptions
    const text = roomSearch.toLowerCase()
    return roomOptions.filter(opt => opt.label.toLowerCase().includes(text))
  }, [roomOptions, roomSearch]);


  const handleStudyModeChange = (mode) => {
    setStudyMode(mode);
    setSelectedDays([]);
    // Wyczyść zaznaczenia, aby uniknąć przenoszenia opcji między trybami
    setSelectedSubjectIds([]);
    syncAssignedOptionsForSubjects([]);
  };

  const handleDirectionChange = (direction) => {
    setDirectionFilter(direction);
    // Przedmioty z innych kierunków nie mogą zostać w ukrytym zaznaczeniu.
    setSelectedSubjectIds([]);
    syncAssignedOptionsForSubjects([]);
    setSubjectPage(0);
  };

  const semesterDisplayGroups = useMemo(() => {
    const groups = {};
    const activeStudyMode = normalizeStudyModeValue(studyMode);
    const specializedSemModeKeys = new Set();

    (directionFilteredSubjectOptions || []).forEach(option => {
      const semRaw = String(option.semestr ?? '').trim();
      const semKey = semRaw || 'inne';
      const specRaw = String(option.specjalnosc || '').trim();

      if (['1', '5', '6', '8'].includes(semKey) && specRaw) {
        specializedSemModeKeys.add(`${semKey}|${activeStudyMode}`);
      }
    });

    (directionFilteredSubjectOptions || []).forEach(option => {
      const semRaw = String(option.semestr ?? '').trim();
      const semKey = semRaw || 'inne';
      const optionMode = normalizeStudyModeValue(option.tryb);
      const specRaw = String(option.specjalnosc || '').trim();

      // Subjects with a specific mode must match the active mode.
      // Subjects without a mode (tryb is null/empty) are considered universal and are always included.
      if (option.tryb && optionMode !== activeStudyMode) {
        return;
      }

      if (['6', '8'].includes(semKey) && !specRaw && specializedSemModeKeys.has(`${semKey}|${activeStudyMode}`)) {
        return;
      }

      const key = `${semKey}|${activeStudyMode}|${specRaw || 'ogolne'}`;
      if (!groups[key]) {
        const label = specRaw
          ? `Semestr ${semKey} / ${specRaw} (${activeStudyMode})`
          : (semKey === 'inne' ? `Inne (${activeStudyMode})` : `Semestr ${semKey} (${activeStudyMode})`);

        groups[key] = {
          sem: semKey,
          tryb: activeStudyMode,
          specjalnosc: specRaw || null,
          label,
          options: []
        };
      }
      groups[key].options.push(option);
    });

    if (activeStudyMode === 'STAC') {
      for (const direction of ['INF', 'IDSI']) {
        const key = `1|STAC|${direction}`;
        if (!groups[key]) {
          groups[key] = {
            sem: '1',
            tryb: 'STAC',
            specjalnosc: direction,
            label: `Semestr 1 / ${direction} (STAC)`,
            options: [],
          };
        }
      }
    }

    return Object.values(groups).sort((a, b) => {
      // Sortowanie po etykiecie jest bardziej przewidywalne i obsługuje wszystkie przypadki.
      return a.label.localeCompare(b.label);
    });
  }, [directionFilteredSubjectOptions, studyMode]);

  const toggleSemesterExpand = (sem) => {
    setExpandedSemesters((prev) => ({ ...prev, [sem]: !prev[sem] })) // Use full key
  }

  const getAssignedOptionIds = (subjectIds, field) => {
    const selectedIds = new Set((subjectIds || []).map(Number));
    return Array.from(new Set(
      (subjectOptions || [])
        .filter((subject) => selectedIds.has(Number(subject.value)))
        .flatMap((subject) => Array.isArray(subject[field]) ? subject[field] : [])
        .map(Number)
        .filter(Number.isFinite)
    ));
  };

  const syncAssignedOptionsForSubjects = (subjectIds) => {
    const assignedLecturerIds = getAssignedOptionIds(subjectIds, 'lecturerIds');
    const assignedRoomIds = getAssignedOptionIds(subjectIds, 'roomIds');
    const activeExcludedLecturerIds = excludedAssignedLecturerIds.filter((id) => assignedLecturerIds.includes(id));
    const activeExcludedRoomIds = excludedAssignedRoomIds.filter((id) => assignedRoomIds.includes(id));

    setExcludedAssignedLecturerIds(activeExcludedLecturerIds);
    setExcludedAssignedRoomIds(activeExcludedRoomIds);
    setSelectedLecturerIds(Array.from(new Set([
      ...manuallySelectedLecturerIds,
      ...assignedLecturerIds.filter((id) => !activeExcludedLecturerIds.includes(id)),
    ])));
    setSelectedRoomIds(Array.from(new Set([
      ...manuallySelectedRoomIds,
      ...assignedRoomIds.filter((id) => !activeExcludedRoomIds.includes(id)),
    ])));
  };

  const toggleGroupSubjects = (group) => {
    const subjectIds = (group.options || [])
      .map(option => Number(option.value))
      .filter(id => !Number.isNaN(id));

    const allSelected = subjectIds.length > 0 && subjectIds.every(id => visibleSelectedSubjectIds.includes(id));

    if (allSelected) {
      const nextSelectedSubjectIds = visibleSelectedSubjectIds.filter(id => !subjectIds.includes(id));
      setSelectedSubjectIds(nextSelectedSubjectIds);
      syncAssignedOptionsForSubjects(nextSelectedSubjectIds);
      return;
    }

    const nextSelectedSubjectIds = Array.from(new Set([...visibleSelectedSubjectIds, ...subjectIds]));
    setSelectedSubjectIds(nextSelectedSubjectIds);
    syncAssignedOptionsForSubjects(nextSelectedSubjectIds);
  };

  const toggleSubjectSelection = (subjectId) => {
    const subject = (subjectOptions || []).find((option) => Number(option.value) === Number(subjectId));
    const isSelected = visibleSelectedSubjectIds.includes(subjectId);

    if (!subject) return;

    const nextSelectedSubjectIds = isSelected
      ? visibleSelectedSubjectIds.filter((id) => id !== subjectId)
      : Array.from(new Set([...visibleSelectedSubjectIds, subjectId]));

    setSelectedSubjectIds(nextSelectedSubjectIds);
    syncAssignedOptionsForSubjects(nextSelectedSubjectIds);
  };

  const currentWeekdays = studyMode === 'STAC' ? fullTimeWeekdays : partTimeWeekdays;

  const toggleDay = (day, setFn, values) => {
    const next = values.includes(day)
      ? values.filter((item) => item !== day)
      : [...values, day]
    setFn(next)
  }

  const togglePreferredLecturerDay = (day) => toggleDay(day, setPreferredLecturerDays, preferredLecturerDays)

  const toggleLecturerSelection = (lecturerId) => {
    const isSelected = selectedLecturerIds.includes(lecturerId);
    const assignedIds = getAssignedOptionIds(selectedSubjectIds, 'lecturerIds');
    const nextManualIds = isSelected
      ? manuallySelectedLecturerIds.filter((id) => id !== lecturerId)
      : [...manuallySelectedLecturerIds, lecturerId];
    const nextExcludedIds = isSelected && assignedIds.includes(lecturerId)
      ? Array.from(new Set([...excludedAssignedLecturerIds, lecturerId]))
      : excludedAssignedLecturerIds.filter((id) => id !== lecturerId);
    setManuallySelectedLecturerIds(nextManualIds);
    setExcludedAssignedLecturerIds(nextExcludedIds);
    setSelectedLecturerIds(Array.from(new Set([
      ...nextManualIds,
      ...assignedIds.filter((id) => !nextExcludedIds.includes(id)),
    ])));
  };

  const toggleRoomSelection = (roomId) => {
    const isSelected = selectedRoomIds.includes(roomId);
    const assignedIds = getAssignedOptionIds(selectedSubjectIds, 'roomIds');
    const nextManualIds = isSelected
      ? manuallySelectedRoomIds.filter((id) => id !== roomId)
      : [...manuallySelectedRoomIds, roomId];
    const nextExcludedIds = isSelected && assignedIds.includes(roomId)
      ? Array.from(new Set([...excludedAssignedRoomIds, roomId]))
      : excludedAssignedRoomIds.filter((id) => id !== roomId);
    setManuallySelectedRoomIds(nextManualIds);
    setExcludedAssignedRoomIds(nextExcludedIds);
    setSelectedRoomIds(Array.from(new Set([
      ...nextManualIds,
      ...assignedIds.filter((id) => !nextExcludedIds.includes(id)),
    ])));
  };


  const handleOptimizationProfileChange = (profileId) => {
    setSelectedProfile(profileId);
    const profile = optimizationProfiles.find((item) => item.id === profileId);
    if (profile?.maxHour) {
      setMaxHour(profile.maxHour);
    }
  };

  const handleGenerate = async () => {
    console.log('slots before generate:', slots);
    setLoading(true)
    const progressId = createGenerationId();
    setGenerationProgressId(progressId);
    setGenerationClientStage('Pobieranie preferencji wykładowców');
    generationStartedAtRef.current = performance.now()
    setGenerationElapsedSeconds(0)
    setGeneratorError('')
    setGenerationStats(null);
    setGeneratorMessage('')

    // Pobierz preferencje tylko dla małej liczby wykładowców.
    // Dla więksych zestawów nie wykonujemy osobnych requestów, bo
    // to znacząco wydłuża czas oczekiwania w frontendzie, a brak preferencji
    // nie blokuje poprawnego działania generowania.
    const allLecturerPrefs = {};
    const lecturerIdsForPrefs = selectedLecturerIds.slice(0, 20);
    if (lecturerIdsForPrefs.length > 0) {
      try {
        const prefPromises = lecturerIdsForPrefs.map(id =>
          apiFetch(`/wykladowca/${id}/preferences`).then(res => res.ok ? res.json() : Promise.resolve({ preferences: {} }))
        );
        const results = await Promise.allSettled(prefPromises);
        results.forEach((result, index) => {
          if (result.status !== 'fulfilled') return;
          const preferences = result.value?.preferences || {};
          if (preferences && Object.keys(preferences).length > 0) {
            allLecturerPrefs[lecturerIdsForPrefs[index]] = preferences;
          }
        });
      } catch (e) {
        console.error("Błąd podczas pobierania wszystkich preferencji wykładowców:", e);
      }
    }

    const effectiveSelectedSemesters = (Array.isArray(resolvedSelectedSemesters) ? resolvedSelectedSemesters : []).filter(Boolean);

    if (!effectiveSelectedSemesters.length && !visibleSelectedSubjectIds.length) {
      setGeneratorError('Proszę wybrać semestr lub przynajmniej przedmioty przed wygenerowaniem planu.');
      setGenerationElapsedSeconds((performance.now() - generationStartedAtRef.current) / 1000)
      setLoading(false);
      return;
    }

    try {
      setGenerationClientStage('Wysyłanie kryteriów do generatora');
      const response = await apiFetch('/plan/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
          selectedDays,
          selectedSubjectIds: visibleSelectedSubjectIds,
          selectedLecturerIds,
          selectedRoomIds,
          selectedSemesters: effectiveSelectedSemesters,
          effectiveSelectedSemesters,
          algorithm: 'cp-sat',
          maxTimeSeconds: 50,
          preferredLecturerDays,
          randomize: true,
          progressId,

          ...(windowLimitEnabled ? { maxWindowMinutes } : {}),
          preferredTimeStart: preferredTimeEnabled ? preferredTimeStart : '',
          preferredTimeEnd: preferredTimeEnabled ? preferredTimeEnd : '',
          optimizationProfile: selectedProfile,
          scenarioName: scenarioName.trim() || undefined,
          scenarioDescription: scenarioDescription.trim() || undefined,
          maxHour,
          lecturerPreferences: allLecturerPrefs,
          studyMode,
        }),
      })
      const result = await response.json()
      if (!response.ok) {
        throw new Error(result.error || 'Błąd generowania planu')
      }

      // Logika do łączenia planów ogólnych ze specjalizacyjnymi.
      const processedResult = Object.fromEntries(
        Object.entries(result || {}).map(([key, specResult]) => [key, { ...(specResult || {}) }])
      );
      const keys = Object.keys(processedResult);
      const groups = {};

      // 1. Grupuj plany po semestrze i trybie
      keys.forEach(key => {
          const [sem, spec, mode] = key.split('|');
          const groupKey = `${sem}|${mode}`;
          if (!groups[groupKey]) {
              groups[groupKey] = { general: null, specs: [] };
          }
          if (spec === 'Ogólne') {
              groups[groupKey].general = key;
          } else {
              groups[groupKey].specs.push(key);
          }
      });

      // 2. Jeśli w grupie jest plan ogólny i plany specjalizacyjne, połącz je
      for (const groupKey in groups) {
          const group = groups[groupKey];
          if (group.general && group.specs.length > 0) {
              const generalData = processedResult[group.general];
              if (!generalData) continue;

              group.specs.forEach(specKey => {
                  const specData = processedResult[specKey];
                  if (!specData) return;

                  // Połącz i usuń duplikaty z listy zajęć zaplanowanych
                  if (specData.plan && generalData.plan) {
                    const combinedPlan = [...specData.plan, ...generalData.plan];
                    specData.plan = Array.from(new Map(combinedPlan.map(item => [JSON.stringify(item), item])).values());
                  }

                  // Połącz i usuń duplikaty z listy zajęć niezaplanowanych
                  if (specData.unscheduled && generalData.unscheduled) {
                    const combinedUnscheduled = [...specData.unscheduled, ...generalData.unscheduled];
                    specData.unscheduled = Array.from(new Map(combinedUnscheduled.map(item => [item.id, item])).values());
                  }
              });
              
              // Usuń plan ogólny, ponieważ został już włączony do planów specjalizacyjnych
              delete processedResult[group.general];
          }
      }

      Object.values(processedResult).forEach((specResult) => {
        if (!specResult.stats?.optimization) return;
        const scheduledIds = new Set((specResult.plan || [])
          .map((item) => item.sourceId ?? item.courseId ?? item.id)
          .filter((id) => id != null)
          .map(String));
        const unscheduledIds = new Set((specResult.unscheduled || [])
          .map((item) => item.sourceId ?? item.courseId ?? item.id ?? item.zajecia_id)
          .filter((id) => id != null)
          .map(String)
          .filter((id) => !scheduledIds.has(id)));
        specResult.stats.optimization = reconcileOptimizationReport(
          specResult.stats.optimization,
          unscheduledIds.size
        );
      });

      const firstSemesterSelection = effectiveSelectedSemesters.length > 0 ? effectiveSelectedSemesters[0] : null;
      const [firstSemesterRaw = ''] = String(firstSemesterSelection || '').split('|');
      const semesterNumbers = getSemesterNumbers(firstSemesterRaw);
      // Bierzemy ostatnią liczbę, ponieważ w przypadku "4/8" (rok/semestr), "8" jest numerem semestru.
      const firstSemester = semesterNumbers.length > 0 ? semesterNumbers[semesterNumbers.length - 1] : null;
      const [semValue = '', modeValue = '', specValue = ''] = String(firstSemesterSelection || '').split('|');
      const normalizedSemValue = normalizeSemesterValue(semValue);
      const normalizedSpecValue = normalizeSpecializationValue(specValue);
      const initialSemesterFilter = normalizedSemValue
        ? (normalizedSpecValue ? `${normalizedSemValue}|${normalizedSpecValue}` : normalizedSemValue)
        : null;
      // Aggregate stats and messages from all generated plans
      const allUnscheduled = Object.values(processedResult).flatMap(specResult => specResult.unscheduled || []);
      const skippedCount = allUnscheduled.length;

      const aggregatedStats = Object.values(processedResult).reduce((acc, specResult) => {
        if (!specResult.stats) return acc;
        // Aggregate hard, soft, prefs stats
        ['hard', 'hardCourses', 'hardStudentAssignments', 'soft', 'prefs'].forEach(key => {
          if (specResult.stats[key]) {
            if (!acc[key]) acc[key] = { ok: 0, total: 0 };
            acc[key].ok += specResult.stats[key].ok || 0;
            acc[key].total += specResult.stats[key].total || 0;
          }
        });
        if (specResult.stats.generationTimeMs && !acc.generationTimeMs) {
          acc.generationTimeMs = specResult.stats.generationTimeMs;
        }
        if (specResult.stats.optimization
          && (acc.optimization?.objectiveValue == null
            || !Number.isFinite(Number(acc.optimization.objectiveValue)))
          && specResult.stats.optimization.objectiveValue != null
          && Number.isFinite(Number(specResult.stats.optimization.objectiveValue))) {
          acc.optimization = specResult.stats.optimization;
        }
        return acc;
      }, {});
      aggregatedStats.optimization = aggregateObjectiveReports(
        Object.values(processedResult).map((specResult) => (
          specResult.stats?.combinedOptimization || specResult.stats?.optimization
        ))
      ) || aggregatedStats.optimization;

      const finalStats = Object.keys(aggregatedStats).length > 0 ? {
        ...aggregatedStats,
        hardOkPct: aggregatedStats.hard?.total > 0 ? Math.round((aggregatedStats.hard.ok / aggregatedStats.hard.total) * 100) : 100,
        softOkPct: aggregatedStats.soft?.total > 0 ? Math.round((aggregatedStats.soft.ok / aggregatedStats.soft.total) * 100) : 100,
        preferredOkPct: aggregatedStats.prefs?.total > 0 ? Math.round((aggregatedStats.prefs.ok / aggregatedStats.prefs.total) * 100) : 100,
      } : null;

      setGenerationStats(finalStats);
      onGenerate({
        plan: processedResult,
        plans: processedResult,
        stats: finalStats,
        mode: studyMode,
        semester: firstSemester,
        semesterFilter: initialSemesterFilter,
        studyModeLabel: modeValue || studyMode,
        specializationLabel: normalizedSpecValue || null,
      });

      const scenarioSuffix = scenarioName.trim() ? ` Zapisano scenariusz „${scenarioName.trim()}”.` : '';
      setGeneratorMessage(
        (skippedCount > 0
          ? `Wygenerowano plan częściowy. Nie udało się zaplanować ${skippedCount} zajęć.`
          : 'Plan został wygenerowany pomyślnie.') + scenarioSuffix
      )
    } catch (err) {
      console.error(err)
      setGeneratorError(err.message || 'Błąd generowania planu')
    } finally {
      setGenerationElapsedSeconds((performance.now() - generationStartedAtRef.current) / 1000)
      setLoading(false)
      setGenerationClientStage('');
    }
  }

  return (
    <div className="student-menu-page" style={{ maxWidth: 'none', width: '100%', padding: '1rem 2rem' }}>
      <div className="generator-layout" style={{ display: 'flex', gap: '24px', alignItems: 'flex-start', width: '100%' }}>
        {/* --- Generator Form --- */}
        <div className="student-plan-card admin-form-card generator-form" style={{ flex: '1 1 100%', width: '100%', maxWidth: '100%', margin: 0 }}>
          <div className="plan-header">
            <div className="plan-label">Generator planu</div>
            <h1>Ustaw kryteria planu zajęć</h1>
            <p className="plan-subtitle">Wybierz preferencje wykładowców, dni i optymalizację.</p>
          </div>

          <section className="generator-settings-section">
            <div className="generator-settings-heading">
              <h2>Tryb studiów</h2>
              <p>Wybierz tryb, dla którego ma zostać przygotowany plan.</p>
            </div>
            <div className="generator-choice-grid" role="radiogroup" aria-label="Tryb studiów">
              <label className={`generator-choice-option${studyMode === 'STAC' ? ' is-selected' : ''}`}>
                <input type="radio" name="studyMode" value="STAC" checked={studyMode === 'STAC'} onChange={() => handleStudyModeChange('STAC')} />
                <span>Stacjonarne</span>
              </label>
              <label className={`generator-choice-option${studyMode === 'NSTAC' ? ' is-selected' : ''}`}>
                <input type="radio" name="studyMode" value="NSTAC" checked={studyMode === 'NSTAC'} onChange={() => handleStudyModeChange('NSTAC')} />
                <span>Niestacjonarne</span>
              </label>
            </div>
          </section>

          <section className="generator-settings-section">
            <div className="generator-settings-heading">
              <h2>Kierunek studiów</h2>
              <p>Ogranicz listę przedmiotów do wybranego kierunku. Przedmioty wspólne są dostępne dla każdego kierunku.</p>
            </div>
            <div className="generator-choice-grid" role="radiogroup" aria-label="Kierunek studiów">
              {directionFilterOptions.map((direction) => (
                <label
                  key={direction.value}
                  className={`generator-choice-option${directionFilter === direction.value ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="directionFilter"
                    value={direction.value}
                    checked={directionFilter === direction.value}
                    onChange={() => handleDirectionChange(direction.value)}
                  />
                  <span>{direction.label}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="generator-settings-section">
            <div className="generator-settings-heading">
              <h2>Dni zajęć</h2>
              <p>Zaznacz dni, w których generator może umieszczać zajęcia.</p>
            </div>
            <div className="generator-day-grid" role="group" aria-label="Dni zajęć">
              {currentWeekdays.map((day) => (
                <label
                  key={day.value}
                  className={`generator-day-option${selectedDays.includes(day.value) ? ' is-selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={selectedDays.includes(day.value)}
                    onChange={() => toggleDay(day.value, setSelectedDays, selectedDays)}
                  />
                  <span>{day.label}</span>
                </label>
              ))}
            </div>
          </section>
          
          <section className="generator-settings-section generator-data-section">
            <div className="generator-settings-heading">
              <h2>Wybierz dane z bazy danych</h2>
              <p>Najpierw wybierz semestry, a następnie doprecyzuj przedmioty, wykładowców i sale.</p>
            </div>
            <div className="generator-semester-selection">
              <strong className="generator-selection-title">Semestry</strong>
              <p className="generator-selection-hint" role="note">
                Aby utworzyć plan dla konkretnego kierunku lub specjalności, wybierz tryb studiów powyżej,
                a następnie zaznacz pozycję „Semestr … / nazwa specjalności” w tym trybie. Każdy semestr
                i specjalność zaznacz osobno. Opcja kierunku lub specjalności wybiera tylko przypisane do niej
                przedmioty; kliknij „Pokaż”, aby wybrać tylko niektóre. Przedmioty ogólne wybierz osobno,
                zaznaczając pozycję bez nazwy specjalności.
              </p>
              <div className="generator-semester-groups">
                {semesterDisplayGroups.map((group) => {
                  const groupSubjects = directionFilteredSubjectOptions.filter(subject => matchesSemesterGroup(subject, group));
                  const groupSubjectIds = groupSubjects.map(subject => Number(subject.value)).filter(id => !Number.isNaN(id));
                  const semesterValue = `${group.sem}|${normalizeStudyModeValue(group.tryb)}${group.specjalnosc ? `|${group.specjalnosc}` : ''}`;
                  const allGroupSelected = groupSubjectIds.length > 0 && groupSubjectIds.every(id => visibleSelectedSubjectIds.includes(id));
                  const isGroupSelected = allGroupSelected || selectedSemesters.includes(semesterValue) || groupSubjectIds.some(id => visibleSelectedSubjectIds.includes(id));

                  return (
                    <div key={group.label} className="generator-semester-group">
                      <div className="generator-semester-group__heading">
                        <label className="generator-semester-group__label">
                          <input
                            type="checkbox"
                            checked={isGroupSelected}
                            onChange={() => toggleGroupSubjects(group)}
                          />
                          <span>{group.label}</span>
                        </label>
                        <button
                          className="generator-semester-toggle"
                          type="button"
                          onClick={() => toggleSemesterExpand(group.label)}
                        >
                          {expandedSemesters[group.label] ? 'Ukryj' : 'Pokaż'}
                        </button>
                      </div>

                      {expandedSemesters[group.label] && (
                        <div className="generator-semester-subjects">
                            {groupSubjects.length === 0 ? (
                              <div className="generator-semester-empty">Brak przedmiotów dla tego semestru.</div>
                            ) : (
                              groupSubjects.map(subject => {
                                const isSelected = visibleSelectedSubjectIds.includes(Number(subject.value));
                                return (
                                  <button
                                      key={subject.value}
                                      type="button"
                                      onClick={() => {
                                        const subjectId = Number(subject.value);
                                        toggleSubjectSelection(subjectId);
                                      }}
                                      aria-pressed={isSelected}
                                      className={`generator-semester-subject${isSelected ? ' is-selected' : ''}`}
                                  >
                                      <span>{subject.label}</span>
                                      <span>{isSelected ? '✓' : '›'}</span>
                                  </button>
                                );
                              })
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="form-row generator-option-fields">
              <fieldset className="generator-option-field">
                <legend>Przedmioty ({searchedSubjectOptions.length}; wybrano {visibleSelectedSubjectIds.length})</legend>
                <input
                  type="search"
                  placeholder="Filtruj przedmioty..."
                  aria-label="Filtruj przedmioty"
                  value={subjectSearch}
                  onChange={(event) => {
                    setSubjectSearch(event.target.value);
                    setSubjectPage(0);
                  }}
                />
                <GeneratorOptionList
                  items={searchedSubjectOptions}
                  selectedIds={visibleSelectedSubjectIds}
                  onToggle={toggleSubjectSelection}
                  page={subjectPage}
                  onPageChange={setSubjectPage}
                />
              </fieldset>
              <fieldset className="generator-option-field">
                <legend>Wykładowcy ({searchedLecturerOptions.length}; wybrano {selectedLecturerIds.length})</legend>
                <input
                  type="search"
                  placeholder="Filtruj wykładowców..."
                  aria-label="Filtruj wykładowców"
                  value={lecturerSearch}
                  onChange={(event) => {
                    setLecturerSearch(event.target.value);
                    setLecturerPage(0);
                  }}
                />
                <GeneratorOptionList
                  items={searchedLecturerOptions}
                  selectedIds={selectedLecturerIds}
                  onToggle={toggleLecturerSelection}
                  page={lecturerPage}
                  onPageChange={setLecturerPage}
                />
              </fieldset>
              <fieldset className="generator-option-field">
                <legend>Sale ({searchedRoomOptions.length}; wybrano {selectedRoomIds.length})</legend>
                <input
                  type="search"
                  placeholder="Filtruj sale..."
                  aria-label="Filtruj sale"
                  value={roomSearch}
                  onChange={(event) => {
                    setRoomSearch(event.target.value);
                    setRoomPage(0);
                  }}
                />
                <GeneratorOptionList
                  items={searchedRoomOptions}
                  selectedIds={selectedRoomIds}
                  onToggle={toggleRoomSelection}
                  page={roomPage}
                  onPageChange={setRoomPage}
                />
              </fieldset>
            </div>
          </section>

          <section className="generator-preference-panel">
            <div className="generator-preference-heading">
              <span className="generator-preference-eyebrow">Preferencje planu</span>
              <h2>Preferowane dni zajęć</h2>
              <p>Wybrane dni mają wyższy priorytet. W razie potrzeby generator może zaplanować zajęcia także w inne dni.</p>
            </div>
            <div className="generator-day-grid" role="group" aria-label="Preferowane dni zajęć">
              {allWeekdays.map((d) => (
                <label
                  key={`pref-${d.value}`}
                  className={`generator-day-option${preferredLecturerDays.includes(d.value) ? ' is-selected' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={preferredLecturerDays.includes(d.value)}
                    onChange={() => togglePreferredLecturerDay(d.value)}
                  />
                  <span>{d.label}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="generator-settings-section">
            <div className="generator-settings-heading">
              <h2>Profil optymalizacji i scenariusz</h2>
              <p>Profil automatycznie dobiera wagi kryteriów miękkich. Możesz też nadać nazwę i opis wariantowi planu.</p>
            </div>
            <div className="form-row">
              <label>
                Profil optymalizacji
                <select
                  value={selectedProfile}
                  onChange={(e) => handleOptimizationProfileChange(e.target.value)}
                >
                  {(optimizationProfiles.length > 0
                    ? optimizationProfiles
                    : [{ id: 'balanced', label: 'Zbalansowany', description: '' }]
                  ).map((profile) => (
                    <option key={profile.id} value={profile.id}>{profile.label}</option>
                  ))}
                </select>
              </label>
              <label>
                Nazwa scenariusza (opcjonalnie)
                <input
                  type="text"
                  value={scenarioName}
                  maxLength={150}
                  placeholder="np. Wariant A - semestr zimowy"
                  onChange={(e) => setScenarioName(e.target.value)}
                />
              </label>
            </div>
            {(() => {
              const profile = optimizationProfiles.find((item) => item.id === selectedProfile);
              return profile?.description ? (
                <p style={{ color: '#555', fontSize: '0.95rem' }}>{profile.description}</p>
              ) : null;
            })()}
            <label>
              Opis scenariusza (opcjonalnie)
              <input
                type="text"
                value={scenarioDescription}
                placeholder="Krótki opis założeń wariantu"
                onChange={(e) => setScenarioDescription(e.target.value)}
              />
            </label>
          </section>

          <section className="generator-preference-panel generator-optimization-panel">
            <div className="generator-preference-heading">
              <span className="generator-preference-eyebrow">Dopasuj rozkład</span>
              <h2>Kryteria optymalizacji</h2>
              <p>Ustaw ograniczenie długości przerw i opcjonalny priorytetowy przedział godzinowy.</p>
            </div>
            <div className="generator-optimization-grid">
              <div className="generator-optimization-control">
                <label className="generator-optimization-toggle">
                  <input
                    type="checkbox"
                    checked={windowLimitEnabled}
                    onChange={(e) => setWindowLimitEnabled(e.target.checked)}
                  />
                  <span className="generator-optimization-label">Maksymalna długość okienka</span>
                </label>
                {windowLimitEnabled && (
                  <div className="generator-optimization-body">
                    <span className="generator-optimization-input">
                      <input
                        type="number"
                        min="0"
                        max="720"
                        step="15"
                        inputMode="numeric"
                        value={maxWindowMinutes}
                        onChange={(e) => setMaxWindowMinutes(e.target.value)}
                      />
                      <span>min</span>
                    </span>
                    <small>Dłuższe przerwy między zajęciami tej samej grupy lub tych samych studentów nie będą dopuszczane.</small>
                  </div>
                )}
              </div>
              <div className="generator-optimization-control generator-time-range-control">
                <label className="generator-optimization-toggle">
                  <input
                    type="checkbox"
                    checked={preferredTimeEnabled}
                    onChange={(e) => setPreferredTimeEnabled(e.target.checked)}
                  />
                  <span className="generator-optimization-label">Priorytetowy przedział godzinowy</span>
                </label>
                {preferredTimeEnabled && (
                  <div className="generator-optimization-body">
                    <div className="generator-time-range-inputs">
                      <label>
                        <span>Od</span>
                        <input
                          type="time"
                          step="60"
                          value={preferredTimeStart}
                          onChange={(e) => setPreferredTimeStart(e.target.value)}
                        />
                      </label>
                      <span className="generator-time-range-separator" aria-hidden="true">—</span>
                      <label>
                        <span>Do</span>
                        <input
                          type="time"
                          step="60"
                          value={preferredTimeEnd}
                          onChange={(e) => setPreferredTimeEnd(e.target.value)}
                        />
                      </label>
                    </div>
                    <small>Podaj obie godziny. Pozostaw oba pola puste, aby nie ustawiać priorytetu.</small>
                  </div>
                )}
              </div>
            </div>
          </section>

          <section className="generator-settings-section generator-time-limit-section">
            <div className="generator-settings-heading">
              <h2>Ograniczenia czasowe</h2>
              <p>Określ najpóźniejszą godzinę zakończenia zajęć.</p>
            </div>
            <label className="generator-time-limit-control">
              <span>Maksymalna godzina zakończenia</span>
              <select value={maxHour} onChange={(e) => setMaxHour(Number(e.target.value))}>
                {[12, 13, 14, 15, 16, 17, 18, 19, 20, 21].map((h) => (
                  <option key={h} value={h}>
                    {`${String(h).padStart(2, '0')}:00`}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <div className="admin-form-actions">
            <button type="button" disabled={loading} onClick={handleGenerate}>
              {loading ? 'Generuję...' : 'Generuj'}
            </button>
          </div>

          {loading && (
            <GenerationProgress
              progress={generationProgress || { stage: 'loading', message: generationClientStage }}
              elapsedSeconds={generationElapsedSeconds}
            />
          )}
          {generatorMessage && <p className="success-message">{generatorMessage}</p>}
          {generationStats && (
            <div className="stats-container">
              <h4>Wyniki optymalizacji:</h4>
              {getOptimizationStatusLabel(generationStats.optimization?.status) && (
                <p><strong>Status planu:</strong> {getOptimizationStatusLabel(
                  generationStats.optimization.status
                )}</p>
              )}
              {getObjectiveSummary(generationStats.optimization) ? (
                <p><strong>{getObjectiveSummary(generationStats.optimization).label}:</strong>{' '}
                  {getObjectiveSummary(generationStats.optimization).value.toFixed(2)}</p>
              ) : (
                <p><strong>Ogólny wynik funkcji celu CP-SAT:</strong> brak surowej wartości w raporcie.</p>
              )}
              {generationStats.optimization?.objectiveValue != null && (
                <button
                  type="button"
                  className="objective-breakdown-button"
                  onClick={() => setShowObjectiveBreakdown(true)}
                >
                  Zestawienie kar i premii
                </button>
              )}
              {generationStats.optimization?.unscheduledPenalty != null && (
                <p>Kara za niezaplanowane zajęcia: {Number(generationStats.optimization.unscheduledPenalty).toFixed(2)}
                  {' '}({generationStats.optimization.unscheduledLessons} zajęć)</p>
              )}
              <p>Spełnione ograniczenia twarde: {generationStats.hardOkPct
                ?? (generationStats.hard?.total > 0
                  ? Math.round((generationStats.hard.ok / generationStats.hard.total) * 100)
                  : 100)}%
                {' '}({generationStats.hard?.ok ?? 0}/{generationStats.hard?.total ?? 0})</p>
              <p>Spełnione ograniczenia miękkie: {generationStats.softOkPct
                ?? (generationStats.soft?.total > 0
                  ? Math.round((generationStats.soft.ok / generationStats.soft.total) * 100)
                  : 100)}% ({generationStats.soft?.ok ?? 0}/{generationStats.soft?.total ?? 0})</p>
              <p>Spełnione preferencje: {generationStats.preferredOkPct
                ?? (generationStats.prefs?.total > 0
                  ? Math.round((generationStats.prefs.ok / generationStats.prefs.total) * 100)
                  : 100)}% ({generationStats.prefs?.ok ?? 0}/{generationStats.prefs?.total ?? 0})</p>
              {generationStats.generationTimeMs != null && (
                <p>Czas generowania: <strong>{(generationStats.generationTimeMs / 1000).toFixed(2)} s</strong></p>
              )}
            </div>
          )}
          {showObjectiveBreakdown && generationStats?.optimization?.objectiveValue != null && (
            <div
              className="objective-breakdown-backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setShowObjectiveBreakdown(false);
              }}
            >
              <section
                className="objective-breakdown-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="objective-breakdown-title"
              >
                <div className="objective-breakdown-heading">
                  <h2 id="objective-breakdown-title">Zestawienie kar i premii</h2>
                  <button type="button" onClick={() => setShowObjectiveBreakdown(false)}>Zamknij</button>
                </div>
                <p>{generationStats.optimization.objectiveValueSource
                  === 'joint-selection-plan-evaluation-including-unscheduled-penalty'
                  ? 'Rozbicie obejmuje unikalne zajęcia wszystkich wybranych opcji w semestrze.'
                  : generationStats.optimization.objectiveValueSource
                    === 'selected-variant-objective-aggregation-including-unscheduled-penalty'
                    ? 'Rozbicie sumuje wyniki dostępne dla wybranych wariantów.'
                    : 'Rozbicie dotyczy wybranego wariantu.'}
                  {' '}Wartości dodatnie są karami, a ujemne oznaczają premie.</p>
                {generationStats.optimization.objectiveBreakdown ? (
                  <dl>
                    {objectiveBreakdownLabels.map(([key, label]) => (
                      <div className={key === 'total' ? 'objective-breakdown-total' : ''} key={key}>
                        <dt>{label}</dt>
                        <dd>{Number(generationStats.optimization.objectiveBreakdown[key] || 0).toLocaleString('pl-PL', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                          <small className="objective-breakdown-detail">
                            {describeObjectiveBreakdownDetail(
                              key,
                              generationStats.optimization.objectiveBreakdownDetails?.[key]
                            )}
                          </small>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="objective-breakdown-unavailable">
                    Backend nie zwrócił jeszcze szczegółowego rozbicia. Wdróż aktualizację backendu i wygeneruj plan ponownie.
                  </p>
                )}
              </section>
            </div>
          )}
          {generatorError && <p className="error-message">{generatorError}</p>}
        </div>
      </div>
    </div>
  )
}
