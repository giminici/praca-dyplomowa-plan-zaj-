import { useState, useMemo, useEffect } from 'react'
import { apiFetch } from '../api'
import { copyScheduleEntriesForOverride, formatOverrideDate, scheduleDayNames } from '../planist/dayOverrides.js'
import SchedulePlanSelection from '../shared/SchedulePlanSelection.jsx'
import { scheduleMatchesSelection } from '../shared/schedulePlanSelectionUtils.js'
import ScheduleSearchInput from '../shared/ScheduleSearchInput.jsx'
import { scheduleEntryMatchesSearch } from '../shared/scheduleSearch.js'
import PlanExportControls from '../shared/PlanExportControls.jsx'
import PlanMobileAgenda from '../shared/PlanMobileAgenda.jsx'

const dayMap = {
  'poniedziałek': 'monday', 'poniedzialek': 'monday', 'monday': 'monday',
  'wtorek': 'tuesday', 'tuesday': 'tuesday',
  'środa': 'wednesday', 'sroda': 'wednesday', 'wednesday': 'wednesday',
  'czwartek': 'thursday', 'thursday': 'thursday',
  'piątek': 'friday', 'piatek': 'friday', 'friday': 'friday',
  'sobota': 'saturday', 'saturday': 'saturday',
  'niedziela': 'sunday', 'sunday': 'sunday',
}

const fullTimeDaysOrder = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const partTimeDaysOrder = ['friday', 'saturday', 'sunday'];
const dayLabels = {
  monday: 'Poniedziałek', tuesday: 'Wtorek', wednesday: 'Środa',
  thursday: 'Czwartek', friday: 'Piątek', saturday: 'Sobota', sunday: 'Niedziela',
}

const formatTime = (minutes) => {
  if (minutes == null || Number.isNaN(minutes)) return '';
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
};

function ViewPlan({ user }) {
  const [planData, setPlanData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [selectedGroup, setSelectedGroup] = useState('all');
  const [searchText, setSearchText] = useState('');
  const [planList, setPlanList] = useState([]);
  const [selection, setSelection] = useState(null);
  const [planListLoading, setPlanListLoading] = useState(true);
  const [dayOverrides, setDayOverrides] = useState([]);
  const [selectedDayOverrideId, setSelectedDayOverrideId] = useState('');
  
  const studyMode = selection?.studyMode || user?.tryb || 'STAC';

  useEffect(() => {
    let active = true;
    apiFetch('/plan/list?currentOnly=true&publishedOnly=true')
      .then((availablePlans) => {
        if (active) setPlanList(Array.isArray(availablePlans) ? availablePlans : []);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message);
      })
      .finally(() => {
        if (active) setPlanListLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selection) return undefined;

    let active = true;
    const fetchStudentPlan = async () => {
      try {
        setLoading(true);
        const studentId = user?.idstudent || user?.id;
        const params = new URLSearchParams({
          currentOnly: 'true',
          semester: selection.semester,
        });
        const studentUrl = studentId ? `/plan/student/${studentId}?${params}` : '/plan/last?publishedOnly=true';
        const data = await apiFetch(studentUrl);
        if (!active) return;
        const payload = data?.results || data?.plan || data || {};
        const entries = Object.entries(payload)
          .filter(([key]) => scheduleMatchesSelection(key, selection))
          .flatMap(([, variant]) => (
            Array.isArray(variant?.plan)
              ? variant.plan
              : Array.isArray(variant) ? variant : []
          ));

        setPlanData(entries);
        setDayOverrides(data?.dayOverrides || data?.metadata?.dayOverrides || []);
        setSelectedDayOverrideId('');
        setError(null);
      } catch (err) {
        if (!active) return;
        setError(err.message);
        setPlanData([]);
        setDayOverrides([]);
        setSelectedDayOverrideId('');
      } finally {
        if (active) setLoading(false);
      }
    };

    void fetchStudentPlan();
    return () => {
      active = false;
    };
  }, [user?.id, user?.idstudent, selection]);

  const effectivePlan = useMemo(() => {
    return planData.map(item => ({
      ...item,
      day: item.day || item.day_of_week,
      time: item.time || item.time_day,
      name: item.name || item.przedmiot,
      type: item.type || item.typ,
      group: item.group || item.grupa_nazwa,
      room: item.room || (item.sala_id ? `Sala ${item.sala_id}` : ''),
      lecturer: item.lecturer || null,
      tydzien_od: item.tydzien_od,
      tydzien_do: item.tydzien_do,
      cykl_tygodniowy: item.cykl_tygodniowy,
      start: (item.time || item.time_day || '').split('-')[0]?.trim().slice(0, 5),
      end: (item.time || item.end_time_day || '').split('-')[1]?.trim().slice(0, 5) || item.end_time_day?.slice(0, 5),
    }));
  }, [planData]);

  const uniqueDayOverrides = useMemo(() => (
    [...new Map(dayOverrides.map((override) => [`${override.date}|${override.sourceDay}`, override])).values()]
  ), [dayOverrides]);
  const activeDayOverride = uniqueDayOverrides.find((override) => String(override.id) === String(selectedDayOverrideId));
  const planWithDayOverride = useMemo(() => (
    activeDayOverride
      ? [...effectivePlan, ...copyScheduleEntriesForOverride(effectivePlan, activeDayOverride)]
      : effectivePlan
  ), [effectivePlan, activeDayOverride]);

  const groups = useMemo(() => {
    const g = new Set();
    effectivePlan.forEach(item => {
      if (item.group && item.group !== 'Wszyscy') g.add(item.group);
    });
    return ['all', ...Array.from(g).sort()];
  }, [effectivePlan]);

  const daysOrder = useMemo(() => {
    const defaultDaysOrder = studyMode === 'STAC' ? fullTimeDaysOrder : partTimeDaysOrder;
    const copiedDays = planWithDayOverride
      .filter((item) => item.isDayOverrideCopy)
      .map((item) => dayMap[item.day?.toLowerCase()])
      .filter((day) => day && !defaultDaysOrder.includes(day));
    return [...defaultDaysOrder, ...new Set(copiedDays)];
  }, [studyMode, planWithDayOverride]);

  const filteredPlan = useMemo(() => {
    return planWithDayOverride.filter(item => (
      (selectedGroup === 'all' || item.group === selectedGroup)
      && scheduleEntryMatchesSearch(item, searchText)
    ));
  }, [planWithDayOverride, selectedGroup, searchText]);

  const schedule = useMemo(() => {
    if (!Array.isArray(filteredPlan) || filteredPlan.length === 0) return [];

    const timeToMinutes = (timeStr) => {
      if (!timeStr) return 0;
      const [h, m] = timeStr.split(':').map(Number);
      return h * 60 + m;
    };

    const planWithDuration = filteredPlan.map((item) => {
      const startMinutes = timeToMinutes(item.start);
      const endMinutes = timeToMinutes(item.end);
      const durationInMinutes = (endMinutes > startMinutes) ? (endMinutes - startMinutes) : 90;
      const dayKey = dayMap[item.day?.toLowerCase()] || null;
      return { ...item, duration: durationInMinutes, dayKey };
    });

    const scheduleStartMinutes = 8 * 60;
    const scheduleEndMinutes = 24 * 60;
    const slots = Array.from({ length: (scheduleEndMinutes - scheduleStartMinutes) / 15 }, (_, i) => {
      const totalMinutes = scheduleStartMinutes + i * 15;
      return formatTime(totalMinutes);
    });

    const grid = slots.map((slotTime) => {
      const row = { time: slotTime };
      daysOrder.forEach((day) => {
        row[day] = { items: [], covered: false, rowSpan: 1 };
      });
      return row;
    });

    const itemsByDay = {};
    planWithDuration.forEach((item) => {
      if (!item.dayKey || !item.start || !item.duration) return;
      const startMinutes = timeToMinutes(item.start);
      if (startMinutes < scheduleStartMinutes || startMinutes >= scheduleEndMinutes) return;
      if (!itemsByDay[item.dayKey]) itemsByDay[item.dayKey] = [];
      itemsByDay[item.dayKey].push({ ...item, startMinutes });
    });

    Object.entries(itemsByDay).forEach(([dayKey, items]) => {
      items.sort((a, b) => a.startMinutes - b.startMinutes);
      let segment = [];
      let segmentStart = null;
      let segmentEnd = null;

      const placeSegment = () => {
        if (segment.length === 0 || segmentStart == null || segmentEnd == null) return;
        const layoutStartMinutes = Math.floor(segmentStart / 15) * 15;
        const startSlotIndex = Math.floor((layoutStartMinutes - scheduleStartMinutes) / 15);
        if (startSlotIndex < 0 || startSlotIndex >= grid.length) return;

        let clusterRowSpan = 1;
        const dayCell = grid[startSlotIndex]?.[dayKey];
        if (!dayCell) return;

        dayCell.items = segment.map((item, index) => {
          const offsetSlots = Math.max(0, Math.ceil((item.startMinutes - layoutStartMinutes) / 15));
          const rowSpan = Math.max(1, Math.ceil(item.duration / 15));
          clusterRowSpan = Math.max(
            clusterRowSpan,
            Math.ceil((Math.max(item.startMinutes, layoutStartMinutes) + item.duration - layoutStartMinutes) / 15)
          );
          return {
            name: item.name || 'Zajęcia',
            details: [item.type, item.room].filter(Boolean).join(' • '),
            rowSpan,
            offsetSlots,
            lane: index,
            start: formatTime(item.startMinutes),
            end: formatTime(item.startMinutes + item.duration),
            group: item.group,
            tydzien_od: item.tydzien_od,
            tydzien_do: item.tydzien_do,
            cykl_tygodniowy: item.cykl_tygodniowy,
            isDayOverrideCopy: item.isDayOverrideCopy,
            overrideSourceDay: item.overrideSourceDay,
            overrideDate: item.overrideDate,
          };
        });

        dayCell.rowSpan = clusterRowSpan;
        dayCell.laneCount = segment.length;
        for (let offset = 1; offset < clusterRowSpan; offset += 1) {
          const coveredRow = grid[startSlotIndex + offset];
          if (coveredRow) coveredRow[dayKey].covered = true;
        }
      };

      items.forEach((item) => {
        const itemEnd = item.startMinutes + item.duration;
        if (segment.length > 0 && item.startMinutes >= segmentEnd) {
          placeSegment();
          segment = [];
          segmentStart = null;
          segmentEnd = null;
        }
        if (segment.length === 0) segmentStart = item.startMinutes;
        segment.push(item);
        segmentEnd = Math.max(segmentEnd || 0, itemEnd);
      });
      placeSegment();
    });

    return grid;
  }, [filteredPlan, daysOrder]);

  const dayColumnMinWidth = useMemo(() => {
    const widths = {};
    const sequences = {};
    daysOrder.forEach((day) => {
      widths[day] = undefined;
      sequences[day] = { current: 0, prevEndRow: 0, max: 0 };
    });

    schedule.forEach((row, rowIndex) => {
      daysOrder.forEach((day) => {
        const cell = row[day];
        if (!cell || cell.covered) return;

        if (Array.isArray(cell.items) && cell.items.length >= 3) {
          widths[day] = '280px';
        }

        const seq = sequences[day];
        const startRow = rowIndex;
        const endRow = rowIndex + (cell.rowSpan || 1);

        if (startRow === seq.prevEndRow || startRow === seq.prevEndRow + 1) {
          seq.current += 1;
        } else {
          seq.current = 1;
        }
        seq.prevEndRow = endRow;
        if (seq.current > seq.max) seq.max = seq.current;
      });
    });

    daysOrder.forEach((day) => {
      if (sequences[day].max >= 3) {
        widths[day] = '280px';
      }
    });

    return widths;
  }, [schedule, daysOrder]);

  return (
    <div className="student-plan-page">
      <div className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">Plan zajęć</div>
            <h1>Aktualny plan zajęć</h1>
            <p className="plan-subtitle">
              Zalogowano jako <strong>{user?.login || 'student'}</strong>
            </p>
          </div>

          {uniqueDayOverrides.length > 0 && (
            <div className="plan-select">
              <label>
                Dzień specjalny
                <select value={selectedDayOverrideId} onChange={(event) => setSelectedDayOverrideId(event.target.value)}>
                  <option value="">Standardowy plan tygodniowy</option>
                  {uniqueDayOverrides.map((override) => (
                    <option key={override.id} value={override.id}>
                      {formatOverrideDate(override.date)} — kopia z dnia {scheduleDayNames[override.sourceDay] || override.sourceDay}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {groups.length > 1 && (
            <div className="plan-select">
              <label>
                Filtruj grupę
                <select value={selectedGroup} onChange={(e) => setSelectedGroup(e.target.value)}>
                  {groups.map(g => (
                    <option key={g} value={g}>
                      {g === 'all' ? 'Wszystkie grupy' : g}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <PlanExportControls
            entries={filteredPlan}
            calendarName={`Plan zajęć — ${user?.login || 'student'}${selection?.semester ? ` (semestr ${selection.semester})` : ''}`}
            fileName={`plan_zajec_student_${user?.login || user?.id || 'student'}_semestr_${selection?.semester || 'wszystkie'}`}
            disabled={!selection || schedule.length === 0}
          />
        </div>

        <ScheduleSearchInput
          id="student-plan-search"
          entries={effectivePlan}
          value={searchText}
          onChange={setSearchText}
        />

        {planListLoading ? (
          <p role="status">Ładowanie dostępnych harmonogramów…</p>
        ) : planList.length === 0 && !error ? (
          <p className="empty-state" role="status">
            Żaden harmonogram nie został jeszcze opublikowany. Plan pojawi się tutaj po zatwierdzeniu.
          </p>
        ) : (
          <SchedulePlanSelection
            planKeys={planList.map((plan) => plan.planKey || plan.value?.split('|').slice(1).join('|')).filter(Boolean)}
            selection={selection}
            onSelect={(nextSelection) => {
              setSelection(nextSelection);
              setSelectedGroup('all');
            }}
          />
        )}

        {loading && <p>Ładowanie planu...</p>}
        {error && <p className="error-message">{error}</p>}

        {!planListLoading && selection && !loading && !error && schedule.length === 0 && (
          <p className="empty-state">
            {searchText
              ? 'Brak zajęć pasujących do wyszukiwania.'
              : 'Brak zajęć dla wybranego trybu, kierunku i semestru.'}
          </p>
        )}

        {!loading && !error && schedule.length > 0 && (
          <>
            <div className="plan-print-header">
              <h2>{`Plan zajęć — ${user?.login || 'student'}`}</h2>
              <p>
                {selection?.semester ? `Semestr ${selection.semester} • ` : ''}
                {studyMode === 'STAC' ? 'studia stacjonarne' : 'studia niestacjonarne'}
                {' • wygenerowano '}
                {new Date().toLocaleDateString('pl-PL')}
              </p>
            </div>
            <div className="schedule-wrapper schedule-wrapper--mobile-agenda" style={{ ['--slots-count']: schedule.length, ['--hours-count']: Math.max(1, Math.ceil(schedule.length / 4)), ['--slot-height']: '32px' }}>
            <table className="schedule-table">
              <thead>
                <tr>
                  <th style={{ minWidth: '80px' }}>Godzina</th>
                  {daysOrder.map(day => (
                    <th key={day} style={dayColumnMinWidth[day] ? { minWidth: dayColumnMinWidth[day], width: dayColumnMinWidth[day] } : undefined}>
                      {dayLabels[day]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {schedule.map((row) => (
                  <tr key={row.time}>
                    <td className="time-cell">{row.time.slice(0, 5)}</td>
                    {daysOrder.map(day => {
                      const cellData = row[day];
                      if (!cellData || cellData.covered) {
                        return null;
                      }
                      return (
                        <td
                          key={day}
                          className="plan-cell"
                          rowSpan={cellData.rowSpan || 1}
                          style={dayColumnMinWidth[day] ? { minWidth: dayColumnMinWidth[day], width: dayColumnMinWidth[day] } : undefined}
                        >
                          {cellData.items.length > 0 && (
                            <div className="plan-cell-content" style={{
                              gridTemplateColumns: `repeat(${cellData.laneCount || 1}, minmax(0, 1fr))`,
                              gridTemplateRows: `repeat(${cellData.rowSpan}, minmax(0, 1fr))`,
                              gap: 0,
                            }}>
                              {cellData.items.map((item, itemIdx) => (
                              <div key={itemIdx} className="plan-block plan-block--exercise" style={{
                                gridColumn: item.lane + 1,
                                gridRow: `${item.offsetSlots + 1} / span ${item.rowSpan}`,
                                minHeight: 0,
                              }}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div className="plan-block-title" title={item.fullName || item.name}>{item.name}</div>
                                    {item.group && item.group !== 'Wszyscy' && (
                                      <div className="group-badge">gr. {item.group}</div>
                                    )}
                                  </div>
                                  {item.start && item.end && (
                                    <div className="time-label">{item.start} — {item.end}</div>
                                  )}
                                  {item.details && (
                                    <div className="plan-block-details">{item.details}</div>
                                  )}
                                  {item.isDayOverrideCopy && (
                                    <div className="plan-occurrence-badge">
                                      Kopia zajęć z: {item.overrideSourceDay} — {formatOverrideDate(item.overrideDate)}
                                    </div>
                                  )}
                                  {(item.tydzien_od != null || item.tydzien_do != null || item.cykl_tygodniowy === 'co_2_tygodnie') && (
                                    <div className="plan-occurrence-badge">
                                      {item.tydzien_od != null || item.tydzien_do != null
                                        ? `Tygodnie ${item.tydzien_od || 1}${item.tydzien_do ? `–${item.tydzien_do}` : '+'}`
                                        : ''}
                                      {item.cykl_tygodniowy === 'co_2_tygodnie'
                                        ? `${item.tydzien_od != null || item.tydzien_do != null ? ' · ' : ''}Co 2 tygodnie`
                                        : ''}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <PlanMobileAgenda entries={filteredPlan} />
          </>
        )}

      </div>
    </div>
  );
}

export default ViewPlan
