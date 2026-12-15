// ViewPlan.jsx (poprawiony)
import { useState, useMemo, useEffect, useRef, useCallback } from 'react'
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { apiFetch } from '../api';
import {
  normalizeSpecializationValue,
  isGeneralSpecialization,
  normalizeStudyMode,
  getPlannerSemesters,
  hasInfAndIdsiVariantPair,
  planVariantMatchesSelectedDirection,
  planVariantMatchesSelectedSpecialization,
  courseMatchesSelectedSpecialization,
  parsePlanVariantKey,
  resolveStudyModeForSemester,
  resolveSemesterFilterValue,
} from './planFilters.js';
import { getScheduleExportLayouts } from './scheduleExportLayout.js';
import {
  getScheduleBlockGridColumn,
  getScheduleLaneGridTemplate,
  layoutScheduleLanes,
} from './scheduleLanes.js';
import { calculateManualPlanMetrics } from './manualPlanMetrics.js';
import { calculateManualPlanHours } from './manualPlanHours.js';
import { getOptimizationStatusLabel } from './optimizationStatus.js';
import PlanReviewPanel from './PlanReviewPanel.jsx';
import {
  aggregateObjectiveReports,
  describeObjectiveBreakdownDetail,
  getObjectiveSummary,
  reconcileOptimizationReport,
} from './objectiveReport.js';
import { haveOverlappingScheduleOccurrences } from './scheduleOccurrences.js';
import { copyScheduleEntriesForOverride, formatOverrideDate, normalizeScheduleDay, scheduleDayNames } from './dayOverrides.js';
import { normalizeScheduleEntryForDisplay } from './scheduleEntryDisplay.js';
import {
  getScheduleAvailabilitySegments,
  getScheduleEntryAvailability,
  isScheduleEntryOutsideAvailability,
} from './scheduleAvailability.js';
import {
  getScheduleEntryConflict,
  getScheduleEntryHighlightKeys,
  matchesScheduleEntryConflict,
} from './scheduleConflictHighlights.js';
import { getAvailableSuggestionsForScheduleCell } from './scheduleAvailableSlots.js';
import {
  filterPlanViewEntries,
  getPlanViewFilterOptions,
  resolvePlanEntryLecturerId,
} from './planViewFilters.js';
import {
  getDropStartTime,
  getDropLaneIndex,
  getDropLaneCount,
  getDropPreviewPosition,
  getGrabbedTimeOffset,
  isDropWithinSchedule,
  getScheduleDisplayEntryKey,
  getShiftedStartTime,
} from './scheduleDragPlacement.js';
import { guardDragScrollJumps } from './scheduleDragScrollGuard.js';

const fullTimeDaysOrder = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const partTimeDaysOrder = ['friday', 'saturday', 'sunday'];
const dayLabels = {
  monday: 'Poniedziałek',
  tuesday: 'Wtorek',
  wednesday: 'Środa',
  thursday: 'Czwartek',
  friday: 'Piątek',
  saturday: 'Sobota',
  sunday: 'Niedziela',
}
const editableClassTypes = ['Wykład', 'Ćwiczenia', 'Laboratorium', 'Projekt', 'Seminarium', 'Wykład/Laboratorium', 'Inne'];
const objectiveBreakdownLabels = [
  ['lecturerPreferencePenalty', 'Preferencje prowadzącego'],
  ['preferredStartPenalty', 'Odchylenie od preferowanej godziny'],
  ['preferredDayPenalty', 'Niepreferowany dzień'],
  ['lateHourPenalty', 'Preferowana pora dnia'],
  ['windowGapPenalty', 'Okienka'],
  ['spreadPenalty', 'Nierównomierne rozłożenie zajęć'],
  ['groupingBonus', 'Grupowanie zajęć (premia)'],
  ['adjacencyBonus', 'Sąsiedztwo zajęć (premia)'],
  ['unscheduledPenalty', 'Niezaplanowane zajęcia'],
  ['total', 'Łączna wartość funkcji celu'],
];
const getEditableClassType = (value) => editableClassTypes.find((type) =>
  type.toLocaleLowerCase('pl-PL') === String(value || '').toLocaleLowerCase('pl-PL')
) || 'Inne';
const normalizeLecturerName = (value) => String(value || '')
  .normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLocaleLowerCase('pl-PL');
const normalizePlanDay = (value) => String(value || '')
  .replace(/[łŁ]/g, (letter) => letter === 'ł' ? 'l' : 'L')
  .normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const normalizePlanCourseId = (value) => String(value ?? '').trim().match(/^(\d+)(?:-\d+)?$/)?.[1]
  || String(value ?? '').trim();
const normalizePlanTime = (value) => String(value || '')
  .split('-').map((part) => part.trim().slice(0, 5)).join('-');
const getPlanEntryStartTime = (entry) => String(entry?.startTime || entry?.time || '')
  .split('-')[0].trim().slice(0, 5);
const resolvePlanDayKey = (value) => {
  if (!value) return null;
  if (Object.prototype.hasOwnProperty.call(dayLabels, value)) return value;
  const normalizedValue = normalizePlanDay(value);
  return Object.keys(dayLabels).find((dayKey) => (
    normalizePlanDay(dayLabels[dayKey]) === normalizedValue
    || normalizePlanDay(dayKey) === normalizedValue
  )) || null;
};
const getPlanEntryDayLabel = (entry) => {
  const dayKey = resolvePlanDayKey(entry?.day);
  return dayLabels[dayKey] || entry?.day || '';
};
const getPlanTimeRange = (value) => {
  const [start, end] = String(value || '').split('-').map((part) => part.trim());
  const toMinutes = (time) => {
    if (!/^\d{2}:\d{2}$/.test(time || '')) return null;
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  };
  return { start: toMinutes(start), end: toMinutes(end) };
};
const getSharedPlanResources = (left, right) => {
  const leftGroups = new Set((Array.isArray(left.group || left.grupa) ? left.group || left.grupa : [left.group || left.grupa])
    .flatMap((group) => String(group || '').split(/\s*[,+/;&]\s*/))
    .map((group) => group.trim().toLocaleLowerCase('pl-PL'))
    .filter(Boolean));
  const rightGroups = new Set((Array.isArray(right.group || right.grupa) ? right.group || right.grupa : [right.group || right.grupa])
    .flatMap((group) => String(group || '').split(/\s*[,+/;&]\s*/))
    .map((group) => group.trim().toLocaleLowerCase('pl-PL'))
    .filter(Boolean));
  const leftSemesters = getPlannerSemesters(left.semester ?? left.semesters ?? left.semestr);
  const rightSemesters = getPlannerSemesters(right.semester ?? right.semesters ?? right.semestr);
  const semestersOverlap = leftSemesters.length === 0 || rightSemesters.length === 0
    || leftSemesters.some((semester) => rightSemesters.includes(semester));
  const shared = [];
  if (semestersOverlap && [...leftGroups].some((group) => rightGroups.has(group))) shared.push('grupa');

  const sameResource = (leftId, rightId, leftName, rightName) => (
    leftId != null && rightId != null
      ? String(leftId) === String(rightId)
      : normalizeLecturerName(leftName) !== '' && normalizeLecturerName(leftName) === normalizeLecturerName(rightName)
  );
  if (sameResource(left.lecturerId || left.wykladowca_id, right.lecturerId || right.wykladowca_id, left.lecturer, right.lecturer)) {
    shared.push('prowadzący');
  }
  if (sameResource(left.roomId || left.sala_id, right.roomId || right.sala_id, left.room, right.room)) {
    shared.push('sala');
  }
  const normalizeStudentIds = (entry) => new Set(
    (entry.studentIds instanceof Set
      ? [...entry.studentIds]
      : Array.isArray(entry.studentIds)
        ? entry.studentIds
        : Array.isArray(entry.students)
          ? entry.students
          : entry.students instanceof Set
            ? [...entry.students]
            : [])
      .map(String)
  );
  const leftStudentIds = normalizeStudentIds(left);
  const rightStudentIds = normalizeStudentIds(right);
  if ([...leftStudentIds].some((studentId) => rightStudentIds.has(studentId))) {
    shared.push('studenci');
  } else if (left.studentConflict === true || right.studentConflict === true) {
    shared.push('studenci');
  } else {
    const normalizeType = (value) => String(value || '')
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase('pl-PL');
    const isWholeYearLecture = (entry) => {
      const type = normalizeType(entry.type ?? entry.planType);
      if (!type.includes('wyklad') && !type.includes('lecture')) return false;
      const specialization = String(entry.specialization ?? entry.specjalnosc ?? '')
        .trim()
        .toLocaleUpperCase('pl-PL');
      return !specialization
        || ['Ogólne', 'Ogólna', 'OGÓLNE', 'GENERAL'].includes(specialization);
    };
    if (semestersOverlap
      && (left.studyMode == null || right.studyMode == null
        || normalizeStudyMode(left.studyMode) === normalizeStudyMode(right.studyMode))
      && (isWholeYearLecture(left) || isWholeYearLecture(right))) {
      shared.push('studenci');
    }
  }
  return shared;
};

const formatDate = (dateString) => {
  if (!dateString) return null;
  try {
    // Próba formatowania daty, z obsługą nieprawidłowych formatów
    return new Date(dateString).toLocaleDateString('pl-PL', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    console.error("Invalid date format:", dateString);
    return dateString; // Zwróć oryginalny string w razie błędu
  }
};

const formatTime = (minutes) => {
  if (minutes == null || Number.isNaN(minutes)) return '';
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
};

const getWeekPatternLabel = (item) => {
  const hasWeekRange = item.tydzien_od != null || item.tydzien_do != null;
  const rangeLabel = hasWeekRange
    ? `Tygodnie ${item.tydzien_od || 1}${item.tydzien_do ? `–${item.tydzien_do}` : '+'}`
    : '';
  const cycleLabel = item.cykl_tygodniowy === 'co_2_tygodnie' ? 'Co 2 tygodnie' : '';
  return [rangeLabel, cycleLabel].filter(Boolean).join(' · ');
};

const getSemesterSeasonLabel = (semester) => {
  const semesterNumber = Number(String(semester || '').split('|')[0]);
  if (!Number.isInteger(semesterNumber) || semesterNumber < 1) return '';
  return semesterNumber % 2 === 0 ? 'letni' : 'zimowy';
};

const getCurrentAcademicYearLabel = () => {
  const now = new Date();
  return now.getMonth() >= 9
    ? `${now.getFullYear()}/${now.getFullYear() + 1}`
    : `${now.getFullYear() - 1}/${now.getFullYear()}`;
};

const getHeaderText = (semester, specializationAbbrev = '') => {
  if (!semester) {
    return 'Plan zajęć'; // Fallback
  }

  const semesterPart = String(semester).split('|')[0].trim();
  if (!semesterPart || isNaN(Number(semesterPart))) {
    return 'Plan zajęć';
  }

  const sem = Number(semesterPart);
  const year = Math.ceil(sem / 2);
  const romanMap = { 1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V' };
  const romanYear = romanMap[year] || year;
  return `${romanYear} rok, ${sem} semestr Informatyka${specializationAbbrev ? ` ${specializationAbbrev}` : ''}`;
};

const ScheduleGrid = ({ schedule, studyMode, isEditing = false, isManualPlan = false, conflictingEntryKeys, conflicts = [], availableSuggestions = [], availableSlotDuration = 0, onApplyAvailableSuggestion, lecturerHighlights, selectedLecturerId, lecturerAvailability, lecturerAvailabilityById = {}, availabilityScope = {}, clipboardEntry, onMoveEntry, onOpenConflictResolution, onCopyEntry, onPasteEntry, onEditComment, onRemoveManualEntry }) => {
  const [availabilityDetails, setAvailabilityDetails] = useState(null);
  const [blockDetails, setBlockDetails] = useState(null);
  const openBlockDetails = (item, { day, previewEnd, isConflicting, conflict, availabilitySegments }) => {
    setBlockDetails({
      name: item.fullName || item.name || 'Zajęcia',
      type: item.type,
      lecturer: item.lecturer,
      room: item.room,
      group: item.group,
      dayLabel: dayLabels[day] || day,
      start: item.start,
      end: previewEnd,
      semester: item.semester ?? item.semestr,
      specialization: item.specialization ?? item.specjalnosc,
      comment: item.comment,
      weekPattern: getWeekPatternLabel(item),
      period: item.data_rozpoczecia || item.data_zakonczenia
        ? `${formatDate(item.data_rozpoczecia) || '?'} – ${formatDate(item.data_zakonczenia) || '?'}`
        : '',
      isConflicting,
      conflict,
      entry: item,
      availabilitySegments,
    });
  };
  const draggedEntryRef = useRef(null);
  const dragOverCellRef = useRef(null);
  const dragScrollGuardRef = useRef(null);
  const dragDropPendingRef = useRef(false);
  const releaseDragScrollGuard = () => {
    const guard = dragScrollGuardRef.current;
    dragScrollGuardRef.current = null;
    dragDropPendingRef.current = false;
    guard?.release();
  };
  const scheduleDragScrollGuardRelease = (guard = dragScrollGuardRef.current) => {
    if (!guard) {
      dragDropPendingRef.current = false;
      return;
    }
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (dragScrollGuardRef.current !== guard) return;
        releaseDragScrollGuard();
      });
    });
  };
  const trackDragDropOperation = (operation) => {
    if (!operation || typeof operation.then !== 'function') return;
    const guard = dragScrollGuardRef.current;
    dragDropPendingRef.current = true;
    Promise.resolve(operation).then(
      () => scheduleDragScrollGuardRelease(guard),
      () => scheduleDragScrollGuardRelease(guard)
    );
  };
  useEffect(() => () => {
    const guard = dragScrollGuardRef.current;
    dragScrollGuardRef.current = null;
    dragDropPendingRef.current = false;
    guard?.release();
  }, []);
  const clearDragPreview = () => {
    const previousCell = dragOverCellRef.current;
    if (!previousCell) return;
    previousCell.classList.remove('plan-cell--drag-over');
    previousCell.style.removeProperty('--drop-slot-offset');
    previousCell.style.removeProperty('--drop-slot-count');
    dragOverCellRef.current = null;
  };
  const updateDragPreview = (cell, offsetSlots, slotCount) => {
    if (dragOverCellRef.current !== cell) {
      clearDragPreview();
      cell.classList.add('plan-cell--drag-over');
      dragOverCellRef.current = cell;
    }
    cell.style.setProperty('--drop-slot-offset', offsetSlots);
    cell.style.setProperty('--drop-slot-count', slotCount);
  };
  const daysOrder = useMemo(() => {
    const defaultDaysOrder = (studyMode === 'STAC' || studyMode === 'ST') ? fullTimeDaysOrder : partTimeDaysOrder;
    const extraDays = [];
    (schedule || []).forEach((row) => {
      Object.keys(row).forEach((key) => {
        if (key !== 'time' && !defaultDaysOrder.includes(key) && !extraDays.includes(key)) {
          extraDays.push(key);
        }
      });
    });
    return [...defaultDaysOrder, ...extraDays];
  }, [schedule, studyMode]);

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

        if (Array.isArray(cell.items) && (cell.laneCount || cell.items.length) >= 3) {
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
    <div className="schedule-wrapper" style={{ ['--slot-height']: '32px' }}>
      {isEditing && (
        <p style={{ margin: '0 0 8px', color: '#475569', fontSize: '0.9rem' }}>
          Podświetlona linia wskazuje, gdzie trafi miejsce bloczku, za które go chwycono.
        </p>
      )}
      <table className={`schedule-table${isEditing ? ' schedule-table--editing' : ''}`}>
        <thead>
          <tr>
            <th style={{ minWidth: '80px' }}>Godzina</th>
            {daysOrder.map(day => (<th key={day} style={dayColumnMinWidth[day] ? { minWidth: dayColumnMinWidth[day], width: dayColumnMinWidth[day] } : {}}>{dayLabels[day]}</th>))}
          </tr>
        </thead>
        <tbody>
          {(schedule || []).map((row) => (
            <tr key={row.time}>
              <td className="time-cell">{row.time.slice(0, 5)}</td>
              {daysOrder.map(day => {
                const cellData = row[day];
                if (!cellData || cellData.covered) {
                  return null;
                }
                const laneCount = cellData.items.length === 1
                  ? 1
                  : Math.max(1, Number(cellData.laneCount) || cellData.items.length);
                const gridTemplateColumns = laneCount === 1
                  ? 'minmax(0, 1fr)'
                  : getScheduleLaneGridTemplate(laneCount, cellData.items.length);
                const cellKey = `${day}|${row.time}`;
                const cellStart = getPlanTimeRange(`${row.time}-${row.time}`).start;
                const { highlighted: availableSuggestionsInCell, starts: availableStartsInCell } = (
                  getAvailableSuggestionsForScheduleCell({
                    day: dayLabels[day],
                    startTime: row.time,
                    rowSpan: cellData.rowSpan,
                    duration: availableSlotDuration,
                    suggestions: availableSuggestions,
                  })
                );
                const cellHighlightSlots = cellStart == null
                  ? []
                  : Array.from(
                    { length: cellData.rowSpan || 1 },
                    (_, slotIndex) => lecturerHighlights?.[`${day}|${formatTime(cellStart + slotIndex * 15)}`]
                  );
                const lecturerHighlight = cellHighlightSlots.includes('booked')
                  ? 'booked'
                  : cellHighlightSlots.includes('proposed')
                    ? 'proposed'
                    : null;
                const getDropSlotOffset = (event) => {
                  const cellBounds = event.currentTarget.closest('.plan-cell')?.getBoundingClientRect();
                  if (!cellBounds) return 0;
                  const slotOffset = Math.floor(Math.max(0, event.clientY - cellBounds.top) / 32);
                  return Math.min(Math.max(0, (cellData.rowSpan || 1) - 1), slotOffset);
                };
                return (
                  <td
                    key={day}
                    className={`plan-cell${isEditing ? ' plan-cell--drop-target' : ''}${lecturerHighlight ? ` plan-cell--lecturer-${lecturerHighlight}` : ''}${availableSuggestionsInCell.length ? ' plan-cell--available-slot' : ''}${availableStartsInCell.length ? ' plan-cell--available-start' : ''}`}
                    rowSpan={cellData.rowSpan || 1}
                    tabIndex={isEditing || availableStartsInCell.length ? 0 : undefined}
                    role={availableStartsInCell.length ? 'button' : undefined}
                    aria-label={availableStartsInCell.length
                      ? `Dostępny termin: ${availableStartsInCell.map((suggestion) => `${dayLabels[day]} ${suggestion.startTime}`).join(', ')}`
                      : undefined}
                    style={{
                      ...(dayColumnMinWidth[day] ? { minWidth: dayColumnMinWidth[day], width: dayColumnMinWidth[day] } : {}),
                    }}
                    onClick={availableStartsInCell.length ? (event) => {
                      const cellBounds = event.currentTarget.getBoundingClientRect();
                      const slotOffset = Math.floor(Math.max(0, event.clientY - cellBounds.top) / 32) * 15;
                      const clickedStart = cellStart + slotOffset;
                      const suggestion = availableStartsInCell.find((entry) => (
                        getPlanTimeRange(`${entry.startTime}-${entry.startTime}`).start === clickedStart
                      ));
                      if (suggestion) onApplyAvailableSuggestion?.(suggestion);
                    } : isEditing && clipboardEntry && cellData.items.length === 0 ? (event) => {
                      const cellBounds = event.currentTarget.getBoundingClientRect();
                      const slotOffset = Math.floor(Math.max(0, event.clientY - cellBounds.top) / 32) * 15;
                      const [hours, minutes] = row.time.slice(0, 5).split(':').map(Number);
                      onPasteEntry(clipboardEntry, dayLabels[day], formatTime(hours * 60 + minutes + slotOffset));
                    } : undefined}
                    onKeyDown={isEditing || availableStartsInCell.length ? (event) => {
                      if (isEditing && clipboardEntry && cellData.items.length === 0
                        && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
                        event.preventDefault();
                        onPasteEntry(clipboardEntry, dayLabels[day], row.time);
                        return;
                      }
                      if (availableStartsInCell.length && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault();
                        onApplyAvailableSuggestion?.(availableStartsInCell[0]);
                      }
                    } : undefined}
                    onDragOver={isEditing ? (event) => {
                      event.preventDefault();
                      const slotOffset = getDropSlotOffset(event);
                      const draggedEntry = draggedEntryRef.current;
                      const dropStartTime = getDropStartTime(
                        row.time.slice(0, 5),
                        slotOffset,
                        draggedEntry?.grabOffsetMinutes
                      );
                      if (!isDropWithinSchedule(dropStartTime, draggedEntry?.durationMinutes)) {
                        event.dataTransfer.dropEffect = 'none';
                        clearDragPreview();
                        return;
                      }
                      event.dataTransfer.dropEffect = 'move';
                      const preview = getDropPreviewPosition(
                        slotOffset,
                        draggedEntry?.grabOffsetMinutes,
                        draggedEntry?.durationMinutes
                      );
                      updateDragPreview(event.currentTarget, preview.offsetSlots, preview.slotCount);
                    } : undefined}
                    onDragLeave={(event) => {
                      if (event.currentTarget.contains(event.relatedTarget)) return;
                      if (dragOverCellRef.current === event.currentTarget) clearDragPreview();
                    }}
                    onDrop={isEditing ? (event) => {
                      event.preventDefault();
                      let entry = draggedEntryRef.current;
                      try {
                        const serializedEntry = event.dataTransfer.getData('application/json')
                          || event.dataTransfer.getData('text/plain');
                        if (serializedEntry) entry = JSON.parse(serializedEntry);
                      } catch {
                        // Use the in-memory drag source when the browser doesn't expose serialized data.
                      }
                      draggedEntryRef.current = null;
                      const dropSlotOffset = getDropSlotOffset(event);
                      clearDragPreview();
                      if (entry?.courseId == null) return;
                      const startTime = getDropStartTime(
                        row.time.slice(0, 5),
                        dropSlotOffset,
                        entry.grabOffsetMinutes
                      );
                      if (!startTime) return;
                      const cellBounds = event.currentTarget.getBoundingClientRect();
                      const destinationItems = schedule.flatMap((scheduleRow) => (
                        scheduleRow[day]?.covered
                          ? []
                          : (scheduleRow[day]?.items || []).map((item) => ({
                            ...item,
                            laneCount: scheduleRow[day].laneCount,
                          }))
                      ));
                      const targetLaneCount = getDropLaneCount(
                        destinationItems,
                        startTime,
                        entry.durationMinutes,
                        entry
                      );
                      const targetLane = getDropLaneIndex({
                        pointerX: event.clientX,
                        cellLeft: cellBounds.left,
                        cellWidth: cellBounds.width,
                        laneCount: targetLaneCount,
                        sourceLane: entry.sourceLane,
                        targetHasItems: targetLaneCount > 1,
                      });
                      trackDragDropOperation(onMoveEntry(entry, day, startTime, targetLane));
                    } : undefined}
                  >
                    {cellData.items.length > 0 ? (
                      <div
                        className="plan-cell-content"
                        style={{
                          '--plan-columns': laneCount,
                          display: 'grid',
                          gridTemplateColumns,
                          gap: '8px',
                          alignItems: 'stretch',
                          height: `calc(${cellData.rowSpan || 1} * var(--slot-height))`,
                          minHeight: 0,
                        }}
                      >
                        {cellData.items.map((item, itemIdx) => {
                          const durationRowSpan = item.durationRowSpan || item.rowSpan;
                          const previewDuration = Number(item.duration) || durationRowSpan * 15;
                          const displayStart = item.start || item.sourceStart;
                          const previewEnd = displayStart
                            ? formatTime(Number(displayStart.slice(0, 2)) * 60 + Number(displayStart.slice(3, 5)) + previewDuration)
                            : item.end;
                          const isConflicting = getScheduleEntryHighlightKeys(item)
                            .some((entryKey) => conflictingEntryKeys.has(entryKey));
                          const itemLecturerId = item.lecturerId ?? item.wykladowca_id
                            ?? item.lecturer_id ?? item.idwykladowca;
                          const availabilityRecords = lecturerAvailabilityById[String(itemLecturerId)]?.records || [];
                          const selectedAvailability = getScheduleEntryAvailability(
                            availabilityRecords,
                            item,
                            availabilityScope
                          );
                          const hasSelectedLecturer = selectedLecturerId != null
                            && String(selectedLecturerId).trim() !== '';
                          const itemMatchesSelectedLecturer = hasSelectedLecturer
                            && String(itemLecturerId ?? '') === String(selectedLecturerId);
                          const itemAvailability = hasSelectedLecturer
                            ? (itemMatchesSelectedLecturer
                              ? (Object.keys(selectedAvailability).length > 0 ? selectedAvailability : lecturerAvailability)
                              : {})
                            : selectedAvailability;
                          const isOutsideAvailability = Boolean(
                            itemLecturerId != null
                            && (!hasSelectedLecturer || itemMatchesSelectedLecturer)
                            && isScheduleEntryOutsideAvailability(item, itemAvailability)
                          );
                          const blockConflict = isConflicting
                            ? getScheduleEntryConflict(item, conflicts)
                            : null;
                          const canOpenConflictResolution = Boolean(
                            blockConflict && onOpenConflictResolution
                          );
                          const blockStyle = {
                            alignSelf: 'start',
                            height: `calc(${Math.ceil(previewDuration / 15)} * var(--slot-height))`,
                            minHeight: `calc(${Math.ceil(previewDuration / 15)} * var(--slot-height))`,
                            flex: '1 1 0',
                            minWidth: 0,
                            gridColumn: getScheduleBlockGridColumn({
                              lane: laneCount === 1 ? 0 : item.lane,
                              laneCount,
                            }),
                            gridRow: 1,
                            transform: `translateY(calc(${Number(item.offsetSlots) || 0} * var(--slot-height)))`,
                          };
                          return (
                            <div
                              key={item.overrideCopyId ?? getScheduleDisplayEntryKey(item, cellKey, itemIdx)}
                              data-plan-entry-key={getScheduleDisplayEntryKey(item, cellKey, itemIdx)}
                              className={`plan-block plan-block--${item.planType}${isEditing && item.courseId != null && !item.isDayOverrideCopy ? ' plan-block--draggable' : ''}${isConflicting ? ' plan-block--conflict' : ''}${isOutsideAvailability ? ' plan-block--outside-availability' : ''}`}
                              role="button"
                              aria-label={`${item.fullName || item.name || 'Zajęcia'} — kliknij, aby zobaczyć szczegóły zajęć`}
                              title={(() => {
                                const parts = [
                                  item.fullName || item.name || 'Zajęcia',
                                  item.group ? `gr. ${item.group}` : '',
                                  item.type,
                                  item.lecturer,
                                  item.room,
                                  item.start && previewEnd ? `${item.start}–${previewEnd}` : '',
                                  getWeekPatternLabel(item),
                                  item.comment,
                                  item.data_rozpoczecia || item.data_zakonczenia
                                    ? `Okres: ${formatDate(item.data_rozpoczecia) || '?'} – ${formatDate(item.data_zakonczenia) || '?'}`
                                    : '',
                                ].filter(Boolean).join(' • ');
                                const warnings = [];
                                if (isConflicting) {
                                  warnings.push(`wykryto kolizję terminu${canOpenConflictResolution ? ' — kliknij, aby ją rozwiązać' : ''}`);
                                }
                                if (isOutsideAvailability) {
                                  warnings.push('termin poza dostępnością prowadzącego — kliknij, aby zobaczyć godziny');
                                }
                                if (warnings.length) return `${parts} — ${warnings.join(' — ')}`;
                                if (isEditing && isManualPlan) {
                                  return `${parts} — przeciągnij na siatkę, aby zmienić termin`;
                                }
                                return parts;
                              })()}
                              style={blockStyle}
                              tabIndex={0}
                              draggable={Boolean(isEditing && item.courseId != null && !item.isDayOverrideCopy)}
                              onClick={(event) => {
                                if (event.target.closest?.('button')) return;
                                event.stopPropagation();
                                openBlockDetails(item, {
                                  day,
                                  previewEnd,
                                  isConflicting,
                                  conflict: blockConflict,
                                  availabilitySegments: isOutsideAvailability
                                    ? getScheduleAvailabilitySegments(itemAvailability)
                                    : null,
                                });
                              }}
                              onDragOver={isEditing && isManualPlan ? (event) => {
                                event.preventDefault();
                                event.dataTransfer.dropEffect = 'none';
                              } : undefined}
                              onDrop={isEditing && isManualPlan ? (event) => {
                                event.preventDefault();
                                event.stopPropagation();
                              } : undefined}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  openBlockDetails(item, {
                                    day,
                                    previewEnd,
                                    isConflicting,
                                    conflict: blockConflict,
                                    availabilitySegments: isOutsideAvailability
                                      ? getScheduleAvailabilitySegments(itemAvailability)
                                      : null,
                                  });
                                  return;
                                }
                                if (item.courseId == null || item.isDayOverrideCopy) return;
                                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
                                  event.preventDefault();
                                  onCopyEntry({
                                    courseId: item.courseId,
                                    planEntryId: item.planEntryId,
                                    day: dayLabels[day],
                                    startTime: item.sourceStart,
                                    name: item.fullName || item.name,
                                  });
                                  return;
                                }
                                if (!isEditing) return;
                                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  const shiftedStartTime = getShiftedStartTime(
                                    item.sourceStart,
                                    event.key === 'ArrowUp' ? 'up' : 'down'
                                  );
                                  if (!shiftedStartTime) return;
                                  onMoveEntry({
                                    courseId: item.courseId,
                                    planEntryId: item.planEntryId,
                                    day: dayLabels[day],
                                    startTime: item.sourceStart,
                                    name: item.fullName || item.name,
                                  }, day, shiftedStartTime);
                                }
                              }}
                              onDragStart={isEditing && item.courseId != null && !item.isDayOverrideCopy ? (event) => {
                                const blockBounds = event.currentTarget.getBoundingClientRect();
                                releaseDragScrollGuard();
                                dragScrollGuardRef.current = guardDragScrollJumps(event.currentTarget);
                                // Keep the viewport at its original position throughout the drag
                                // and the resulting plan update.
                                dragScrollGuardRef.current.preserveCurrentScroll();
                                const entry = {
                                  courseId: item.courseId,
                                  planEntryId: item.planEntryId,
                                  planEntryKey: getScheduleDisplayEntryKey(item, cellKey, itemIdx),
                                  startTime: item.sourceStart,
                                  day: dayLabels[day],
                                  time: `${item.start} - ${item.end}`,
                                  grabOffsetMinutes: getGrabbedTimeOffset(
                                    event.clientY,
                                    blockBounds.top,
                                    item.duration
                                  ),
                                  durationMinutes: Number(item.duration) || Math.ceil((item.durationRowSpan || item.rowSpan || 1) * 15),
                                  semester: item.semester,
                                  specialization: item.specialization ?? item.specjalnosc,
                                  group: item.group,
                                  lecturer: item.lecturer,
                                  lecturerId: item.lecturerId ?? item.wykladowca_id ?? item.lecturer_id ?? item.idwykladowca,
                                  roomId: item.roomId,
                                  sourceLane: item.lane,
                                  data_rozpoczecia: item.data_rozpoczecia,
                                  data_zakonczenia: item.data_zakonczenia,
                                  tydzien_od: item.tydzien_od,
                                  tydzien_do: item.tydzien_do,
                                  cykl_tygodniowy: item.cykl_tygodniowy,
                                  sourceCellKey: cellKey,
                                };
                                draggedEntryRef.current = entry;
                                event.dataTransfer.setData('application/json', JSON.stringify(entry));
                                event.dataTransfer.setData('text/plain', JSON.stringify(entry));
                                event.dataTransfer.effectAllowed = 'move';
                              } : undefined}
                              onDragEnd={() => {
                                draggedEntryRef.current = null;
                                clearDragPreview();
                                if (!dragDropPendingRef.current) {
                                  scheduleDragScrollGuardRelease();
                                }
                              }}
                            >
                              <div className="plan-block-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <div className="plan-block-title" title={item.fullName || item.name}>{item.name}</div>
                                {item.group ? (<div className="group-badge">gr. {item.group}</div>) : null}
                              </div>
                              {(item.details || (item.start && previewEnd)) && (
                                <div className={`plan-block-meta${cellData.items.length > 1 ? ' plan-block-meta--grouped' : ''}`}>
                                  {cellData.items.length > 1 ? (
                                    <>
                                      {item.start && previewEnd && (
                                        <div className="time-label">{item.start} — {previewEnd}</div>
                                      )}
                                      {item.details && <div className="plan-block-details">{item.details}</div>}
                                    </>
                                  ) : (
                                    <>
                                      {item.details && <div className="plan-block-details">{item.details}</div>}
                                      {item.start && previewEnd && (
                                        <div className="time-label">{item.start} — {previewEnd}</div>
                                      )}
                                    </>
                                  )}
                                </div>
                              )}
                              {getWeekPatternLabel(item) && (
                                <div className="plan-occurrence-badge" title="Częstotliwość i zakres tygodni zajęć">
                                  {getWeekPatternLabel(item)}
                                </div>
                              )}
                              {item.isDayOverrideCopy && (
                                <div className="plan-occurrence-badge">
                                  Kopia zajęć z: {scheduleDayNames[item.overrideSourceDay] || item.overrideSourceDay} — {formatOverrideDate(item.overrideDate)}
                                </div>
                              )}
                                                            {item.comment && <div className="plan-block-comment">{item.comment}</div>}
                                                            <div className="plan-block-actions">
                                                            {isEditing && isManualPlan && item.planEntryId != null && !item.isDayOverrideCopy && (
                                                              <button
                                                                type="button"
                                                                className="plan-comment-button"
                                                                draggable={false}
                                                                onClick={(event) => {
                                                                  event.stopPropagation();
                                                                  onRemoveManualEntry(item);
                                                                }}
                                                              >
                                                                Usuń z planu
                                                              </button>
                                                            )}
                                                            {isEditing && item.courseId != null && !item.isDayOverrideCopy && (
                                                              <button
                                                                type="button"
                                                                className="plan-comment-button"
                                                                title="Skopiuj bloczek zajęć"
                                                                draggable={false}
                                                                onClick={(event) => {
                                                                  event.stopPropagation();
                                                                  onCopyEntry({
                                                                    courseId: item.courseId,
                                                                    planEntryId: item.planEntryId,
                                                                    day: dayLabels[day],
                                                                    startTime: item.sourceStart,
                                                                    name: item.fullName || item.name,
                                                                  });
                                                                }}
                                                              >
                                                                Kopiuj
                                                              </button>
                                                            )}
                                                            {isEditing && item.courseId != null && !item.isDayOverrideCopy && (
                                                              <button
                                                                type="button"
                                                                className="plan-comment-button"
                                                                draggable={false}
                                                                onClick={(event) => {
                                                                  event.stopPropagation();
                                                                  onEditComment({ courseId: item.courseId, planEntryId: item.planEntryId, day: dayLabels[day], startTime: item.sourceStart, targetDayKey: day, targetStartTime: item.sourceStart, duration: item.duration, group: item.group, name: item.fullName || item.name, comment: item.comment || '', type: getEditableClassType(item.type), lecturer: item.lecturer, lecturerId: item.lecturerId, room: item.room, roomId: item.roomId });
                                                                }}
                                                              >
                                                                Edytuj zajęcia
                                                              </button>
                                                            )}
                                                            </div>
                              {(item.data_rozpoczecia || item.data_zakonczenia) && (
                                                              <div className="plan-block-period">
                                  Okres: {formatDate(item.data_rozpoczecia) || '?'} - {formatDate(item.data_zakonczenia) || '?'}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {availabilityDetails && (
        <div
          className="lecturer-availability-detail-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAvailabilityDetails(null);
          }}
        >
          <section
            className="lecturer-availability-detail"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lecturer-availability-detail-title"
          >
            <header className="lecturer-availability-detail__header">
              <div>
                <p>Dostępność prowadzącego</p>
                <h2 id="lecturer-availability-detail-title">{availabilityDetails.lecturer}</h2>
              </div>
              <button
                type="button"
                aria-label="Zamknij dostępność prowadzącego"
                onClick={() => setAvailabilityDetails(null)}
              >
                ×
              </button>
            </header>
            {availabilityDetails.segments.length > 0 ? (
              <ul>
                {availabilityDetails.segments.map((segment) => (
                  <li key={`${segment.day}|${segment.start}|${segment.end}`}>
                    {dayLabels[segment.day] || segment.day}: {formatTime(segment.start)}–{formatTime(segment.end)}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Brak zadeklarowanych godzin dostępności.</p>
            )}
          </section>
        </div>
      )}
      {blockDetails && (
        <div
          className="plan-block-details-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setBlockDetails(null);
          }}
        >
          <section
            className="plan-block-details-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="plan-block-details-title"
          >
            <header className="plan-block-details-dialog__header">
              <div>
                <p className="plan-block-details-dialog__eyebrow">Szczegóły zajęć</p>
                <h2 id="plan-block-details-title">{blockDetails.name}</h2>
              </div>
              <button
                type="button"
                aria-label="Zamknij szczegóły zajęć"
                onClick={() => setBlockDetails(null)}
              >
                ×
              </button>
            </header>
            <dl className="plan-block-details-list">
              {[
                ['Typ zajęć', blockDetails.type],
                ['Prowadzący', blockDetails.lecturer],
                ['Sala', blockDetails.room],
                ['Grupa', Array.isArray(blockDetails.group) ? blockDetails.group.join(', ') : blockDetails.group],
                ['Termin', [blockDetails.dayLabel, blockDetails.start && blockDetails.end ? `${blockDetails.start}–${blockDetails.end}` : ''].filter(Boolean).join(', ')],
                ['Semestr', blockDetails.semester],
                ['Specjalność', blockDetails.specialization],
                ['Częstotliwość', blockDetails.weekPattern],
                ['Okres', blockDetails.period],
                ['Komentarz', blockDetails.comment],
              ]
                .filter(([, value]) => value != null && String(value).trim() !== '')
                .map(([label, value]) => (
                  <div key={label} className="plan-block-details-list__row">
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
            {blockDetails.isConflicting && onOpenConflictResolution && (
              <div className="plan-block-details-actions">
                <p>Ten blok koliduje z innymi zajęciami w planie.</p>
                <button
                  type="button"
                  onClick={() => {
                    const entry = blockDetails.entry;
                    const conflict = blockDetails.conflict;
                    setBlockDetails(null);
                    onOpenConflictResolution(conflict, entry);
                  }}
                >
                  Rozwiąż kolizję
                </button>
              </div>
            )}
            {blockDetails.availabilitySegments?.length > 0 && (
              <div className="plan-block-details-availability">
                <h3>Poza dostępnością prowadzącego</h3>
                <ul>
                  {blockDetails.availabilitySegments.map((segment) => (
                    <li key={`${segment.day}|${segment.start}|${segment.end}`}>
                      {dayLabels[segment.day] || segment.day}: {formatTime(segment.start)}–{formatTime(segment.end)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};

const buildExportTitle = ({ semester, studyMode, specialization, group, selectedPlanLabel }) => {
  const parts = [];
  if (selectedPlanLabel && selectedPlanLabel !== 'Plan') {
    parts.push(selectedPlanLabel);
  }
  if (semester) {
    parts.push(`Semestr ${semester}`);
  }
  if (studyMode) {
    parts.push(`Tryb ${studyMode}`);
  }
  if (specialization && specialization !== 'all' && specialization !== 'Wszystkie') {
    parts.push(`Specjalność ${specialization}`);
  }
  if (group && group !== 'all') {
    parts.push(`Grupa ${group}`);
  }
  return parts.length > 0 ? `Plan zajęć — ${parts.join(' • ')}` : 'Plan zajęć';
};

const escapeXml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const getExcelColumnName = (columnNumber) => {
  let value = columnNumber;
  let columnName = '';
  while (value > 0) {
    const remainder = (value - 1) % 26;
    columnName = String.fromCharCode(65 + remainder) + columnName;
    value = Math.floor((value - 1) / 26);
  }
  return columnName;
};

const getExportShapeLines = (item) => {
  const title = item.fullName || item.name || 'Zajęcia';
  const titleWithGroup = item.group ? `${title}   gr. ${item.group}` : title;
  const lines = [{ text: titleWithGroup, bold: true, size: 750, color: '000000' }];
  if (item.type) lines.push({ text: item.type, size: 650, color: '000000', align: 'r' });
  if (item.lecturer) lines.push({ text: item.lecturer, size: 650, color: '000000' });
  if (item.comment) lines.push(...String(item.comment).split(/\r?\n/).filter(Boolean).map((text) => ({ text, size: 800, color: '333333', align: 'r' })));
  if (item.room) lines.push({ text: `s. ${item.room}`, bold: true, size: 650, color: '000000' });
  if (item.specjalnosc) lines.push({ text: item.specjalnosc, bold: true, size: 600, color: '000000' });
  const weekPatternLabel = getWeekPatternLabel(item);
  if (weekPatternLabel) lines.push({ text: weekPatternLabel, bold: true, size: 600, color: '000000' });
  if (item.data_rozpoczecia || item.data_zakonczenia) {
    lines.push({ text: `Okres: ${formatDate(item.data_rozpoczecia) || '?'} - ${formatDate(item.data_zakonczenia) || '?'}`, size: 600, color: '000000' });
  }
  if (item.start && item.end) lines.push({ text: `godz. ${item.start} — ${item.end}`, bold: true, size: 650, color: 'FF0000' });
  return lines;
};

const downloadPdfFromSvg = async (svg, fileName) => {
  const svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  const image = new Image();
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('Nie udało się przygotować obrazu planu do PDF.'));
      image.src = svgUrl;
    });
  } finally {
    URL.revokeObjectURL(svgUrl);
  }

  const imageWidth = 4200;
  const imageHeight = 2970;
  const canvas = document.createElement('canvas');
  canvas.width = imageWidth;
  canvas.height = imageHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Przeglądarka nie udostępniła płótna do utworzenia PDF.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, imageWidth, imageHeight);
  context.drawImage(image, 0, 0, imageWidth, imageHeight);
  const jpegBlob = await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Nie udało się zakodować planu do PDF.')), 'image/jpeg', 0.98);
  });
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const encoder = new TextEncoder();
  const pdfParts = [];
  let pdfLength = 0;
  const appendBytes = (bytes) => { pdfParts.push(bytes); pdfLength += bytes.length; };
  const appendText = (text) => appendBytes(encoder.encode(text));
  appendText('%PDF-1.4\n');
  const offsets = [0];
  const addTextObject = (objectNumber, body) => {
    offsets[objectNumber] = pdfLength;
    appendText(`${objectNumber} 0 obj\n${body}\nendobj\n`);
  };
  addTextObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  addTextObject(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  addTextObject(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1190.55 841.89] /Resources << /XObject << /PlanImage 4 0 R >> >> /Contents 5 0 R >>');
  offsets[4] = pdfLength;
  appendText(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
  appendBytes(jpegBytes);
  appendText('\nendstream\nendobj\n');
  const contentStream = 'q\n1190.55 0 0 841.89 0 0 cm\n/PlanImage Do\nQ';
  addTextObject(5, `<< /Length ${encoder.encode(contentStream).length} >>\nstream\n${contentStream}\nendstream`);
  const xrefOffset = pdfLength;
  appendText(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1, 6).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const pdfUrl = URL.createObjectURL(new Blob(pdfParts, { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = pdfUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(pdfUrl), 1000);
};

const addRectangleShapesToWorkbook = async (xlsxBuffer, shapes) => {
  if (shapes.length === 0) return xlsxBuffer;

  const zip = await JSZip.loadAsync(xlsxBuffer);
  const sheetPath = 'xl/worksheets/sheet1.xml';
  const sheetRelsPath = 'xl/worksheets/_rels/sheet1.xml.rels';
  const drawingPath = 'xl/drawings/drawing1.xml';
  let sheetXml = await zip.file(sheetPath).async('string');
  let sheetRelsXml = zip.file(sheetRelsPath)
    ? await zip.file(sheetRelsPath).async('string')
    : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  const relationshipIds = [...sheetRelsXml.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]));
  const drawingRelationshipId = `rId${Math.max(0, ...relationshipIds) + 1}`;

  // Figury nie mogą pozostawiać pod sobą widocznych komórek pomocniczych.
  // Usuwamy je tylko z kopii XLSX zawierającej warstwę rysunków; oryginalny
  // bufor zachowuje komórkowy wariant awaryjny na wypadek błędu eksportu.
  const coveredCells = new Set();
  shapes.forEach(({ columnIndex, rowIndex, rowSpan, offsetSlots = 0 }) => {
    for (let offset = 0; offset < rowSpan; offset += 1) {
      coveredCells.add(`${getExcelColumnName(columnIndex)}${rowIndex + offsetSlots + offset + 3}`);
    }
  });
  coveredCells.forEach((cellReference) => {
    const escapedReference = cellReference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cellPattern = new RegExp(`<c r="${escapedReference}"[^>]*(?:/>|>[\\s\\S]*?<\\/c>)`, 'g');
    sheetXml = sheetXml.replace(cellPattern, '');
  });

  const anchors = shapes.map((shape, index) => {
    const paragraphs = getExportShapeLines(shape.item).map((line) => (
      `<a:p><a:pPr algn="${line.align || 'l'}"/><a:r><a:rPr lang="pl-PL" sz="${line.size}"${line.bold ? ' b="1"' : ''}><a:solidFill><a:srgbClr val="${line.color}"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>${escapeXml(line.text)}</a:t></a:r><a:endParaRPr lang="pl-PL"/></a:p>`
    )).join('');
    const fromRow = shape.rowIndex + (shape.offsetSlots || 0) + 2;
    const toRow = fromRow + shape.rowSpan;
    const fromColumn = shape.columnIndex - 1;
    const toColumn = fromColumn + (shape.columnSpan || 1);
    return `<xdr:twoCellAnchor editAs="twoCell"><xdr:from><xdr:col>${fromColumn}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${toColumn}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:sp><xdr:nvSpPr><xdr:cNvPr id="${index + 1}" name="Zajęcia ${index + 1}"/><xdr:cNvSpPr/></xdr:nvSpPr><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></xdr:spPr><xdr:txBody><a:bodyPr wrap="square" lIns="27432" rIns="27432" tIns="13716" bIns="13716"><a:normAutofit fontScale="60000" lnSpcReduction="0"/></a:bodyPr><a:lstStyle/>${paragraphs}</xdr:txBody></xdr:sp><xdr:clientData/></xdr:twoCellAnchor>`;
  }).join('');
  const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${anchors}</xdr:wsDr>`;

  sheetRelsXml = sheetRelsXml.replace('</Relationships>', `<Relationship Id="${drawingRelationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`);
  sheetXml = sheetXml.replace('</worksheet>', `<drawing r:id="${drawingRelationshipId}"/></worksheet>`);
  let contentTypesXml = await zip.file('[Content_Types].xml').async('string');
  contentTypesXml = contentTypesXml.replace('</Types>', '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>');

  zip.file(sheetPath, sheetXml);
  zip.file(sheetRelsPath, sheetRelsXml);
  zip.file(drawingPath, drawingXml);
  zip.file('[Content_Types].xml', contentTypesXml);
  return zip.generateAsync({ type: 'arraybuffer' });
};

const notifyExportStatus = (exportMeta, message) => {
  if (typeof exportMeta?.onNotify === 'function') {
    exportMeta.onNotify(message);
    return;
  }
  console.warn(message);
};

const handleExportToExcel = async (scheduleData, daysOrder, dayLabelsMap, group, semester, customFileName, exportMeta) => {
  if (!scheduleData || scheduleData.length === 0) {
    notifyExportStatus(exportMeta, 'Brak danych do wyeksportowania.');
    return;
  }

  const gridBorder = {
    top: { style: 'dotted', color: { argb: 'FF000000' } },
    bottom: { style: 'dotted', color: { argb: 'FF000000' } },
    left: { style: 'dotted', color: { argb: 'FF000000' } },
    right: { style: 'dotted', color: { argb: 'FF000000' } },
  };
  const blockBorder = {
    top: { style: 'thin', color: { argb: 'FF000000' } },
    bottom: { style: 'thin', color: { argb: 'FF000000' } },
    left: { style: 'thin', color: { argb: 'FF000000' } },
    right: { style: 'thin', color: { argb: 'FF000000' } },
  };
  const headerStyle = {
    font: { name: 'Arial', bold: true, color: { argb: 'FF000000' }, size: 11 },
    alignment: { vertical: 'middle', horizontal: 'center', wrapText: true },
    border: blockBorder,
  };
  const timeCellStyle = {
    font: { name: 'Arial', bold: true, size: 8, color: { argb: 'FF000000' } },
    alignment: { vertical: 'middle', horizontal: 'center' },
    border: blockBorder,
  };

  const getCellContent = (cellData) => {
    if (!cellData?.items?.length) return { value: '', lineCount: 0 };

    const richText = [];
    let lineCount = 0;
    cellData.items.forEach((item, itemIndex) => {
      // `name` jest skrócone tylko na potrzeby widoku planu. W eksporcie
      // zawsze używamy pełnej nazwy, aby nie pozostawiać wielokropków.
      const titleLine = item.fullName || item.name || 'Zajęcia';
      const titleWithGroup = item.group ? `${titleLine}   gr. ${item.group}` : titleLine;
      const addLine = (text, font) => {
        richText.push({ text: `${text}\n`, font: { name: 'Arial', ...font } });
        // Szerokość pasa bloku to ok. 26 znaków. Uwzględnienie zawijania
        // pozwala dobrać prawidłową wysokość także dla krótkich zajęć.
        lineCount += Math.max(1, Math.ceil(String(text).length / 26));
      };
      if (itemIndex > 0) {
        richText.push({ text: '\n' });
        lineCount += 1;
      }

      addLine(titleWithGroup, { bold: true, size: 10, color: { argb: 'FF000000' } });
      if (item.type) addLine(item.type, { size: 9, color: { argb: 'FF000000' } });
      if (item.lecturer) addLine(item.lecturer, { size: 9, color: { argb: 'FF000000' } });
      if (item.start && item.end) addLine(`godz. ${item.start} — ${item.end}`, { bold: true, size: 9, color: { argb: 'FFFF0000' } });
      if (item.comment) addLine(item.comment, { size: 8, color: { argb: 'FF333333' } });
      if (item.room) addLine(`s. ${item.room}`, { bold: true, size: 9, color: { argb: 'FF000000' } });
      if (item.specjalnosc) addLine(item.specjalnosc, { bold: true, size: 8, color: { argb: 'FF000000' } });
      const weekPatternLabel = getWeekPatternLabel(item);
      if (weekPatternLabel) addLine(weekPatternLabel, { bold: true, size: 8, color: { argb: 'FF000000' } });

      if (item.data_rozpoczecia || item.data_zakonczenia) {
        addLine(`Okres: ${formatDate(item.data_rozpoczecia) || '?'} - ${formatDate(item.data_zakonczenia) || '?'}`, { size: 8, color: { argb: 'FF000000' } });
      }
    });
    return { value: { richText }, lineCount };
  };

  const getClassStyle = () => {
    return {
      font: { name: 'Arial', bold: false, size: 10, color: { argb: 'FF000000' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } },
      alignment: { wrapText: true, vertical: 'top', horizontal: 'left' },
      border: blockBorder,
    };
  };

  const dayLayouts = getScheduleExportLayouts(scheduleData, daysOrder);
  const gridColumnsPerLane = 18;
  let nextColumn = 2;
  dayLayouts.forEach((layout) => {
    layout.startColumn = nextColumn;
    layout.columnSpan = layout.laneCount * gridColumnsPerLane;
    nextColumn += layout.columnSpan;
  });
  const scheduleLastColumn = nextColumn - 1;
  const totalColumns = nextColumn;
  const title = buildExportTitle(exportMeta);
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Plan Zajęć');
  worksheet.columns = [
    { key: 'time', width: 8 },
    ...dayLayouts.flatMap((layout) => Array.from({ length: layout.columnSpan }, () => ({ width: 1.25 }))),
    { key: 'timeEnd', width: 8 },
  ];
  worksheet.pageSetup = {
    orientation: 'landscape', paperSize: 8, fitToPage: true, fitToWidth: 1, fitToHeight: 0,
    showGridLines: true,
    margins: { left: 0.15, right: 0.15, top: 0.2, bottom: 0.2, header: 0.1, footer: 0.1 },
  };
  worksheet.mergeCells(1, 1, 1, totalColumns);
  worksheet.getCell(1, 1).value = title;
  worksheet.getCell(1, 1).style = { ...headerStyle, font: { ...headerStyle.font, size: 13 } };
  worksheet.getRow(1).height = 24;

  const headerRow = worksheet.getRow(2);
  const timeHeaderStyle = {
    ...headerStyle,
    font: { ...headerStyle.font, size: 9 },
  };
  headerRow.getCell(1).value = 'Godzina';
  headerRow.getCell(1).style = timeHeaderStyle;
  headerRow.getCell(totalColumns).value = 'Godzina';
  headerRow.getCell(totalColumns).style = timeHeaderStyle;
  dayLayouts.forEach((layout) => {
    const headerCell = headerRow.getCell(layout.startColumn);
    headerCell.value = dayLabelsMap[layout.day];
    headerCell.style = headerStyle;
    if (layout.columnSpan > 1) {
      worksheet.mergeCells(2, layout.startColumn, 2, layout.startColumn + layout.columnSpan - 1);
    }
  });
  headerRow.height = 22;

  scheduleData.forEach((row, rowIndex) => {
    const excelRow = worksheet.getRow(rowIndex + 3);
    excelRow.getCell(1).value = row.time.slice(0, 5);
    excelRow.getCell(1).style = timeCellStyle;
    // Jeden wiersz odpowiada 15 minutom. Prostokąty zajęć są tworzone
    // przez pionowe scalanie odpowiedniej liczby takich wierszy.
    excelRow.height = 9.5;
    daysOrder.forEach((day, dayIndex) => {
      const cellData = row[day];
      const cell = excelRow.getCell(dayIndex + 2);
      cell.value = '';
      cell.style = { alignment: { wrapText: true, vertical: 'top', horizontal: 'left' }, border: gridBorder };
      // Nie pomijaj komórki oznaczonej jako covered. W widoku HTML oznacza ona
      // fragment scalonego bloku, ale mogą w niej zaczynać się zajęcia równoległe.
      // W arkuszu nie scalamy komórek, aby żaden wpis nie został ukryty.
      if (!cellData) return;
      const content = getCellContent(cellData);
      cell.value = content.value;
      if (cellData.items.length > 0) {
        const classStyle = getClassStyle();
        cell.font = classStyle.font;
        cell.alignment = classStyle.alignment;
        cell.border = classStyle.border;
      }
    });
  });

  // Wyczyść siatkę bazową, a następnie narysuj każdy blok w przypisanym pasie.
  scheduleData.forEach((row, rowIndex) => {
    const excelRow = worksheet.getRow(rowIndex + 3);
    for (let columnIndex = 2; columnIndex <= scheduleLastColumn; columnIndex += 1) {
      const cell = excelRow.getCell(columnIndex);
      cell.value = '';
      cell.style = { alignment: { wrapText: true, vertical: 'top', horizontal: 'left' }, border: gridBorder };
    }
    const rightTimeCell = excelRow.getCell(totalColumns);
    rightTimeCell.value = row.time.slice(0, 5);
    rightTimeCell.style = timeCellStyle;
  });

  const exportShapes = [];
  dayLayouts.forEach((layout) => {
    layout.placements.forEach(({ item, rowIndex, rowSpan, offsetSlots, startFraction, widthFraction }) => {
      const startColumnOffset = Math.round(startFraction * layout.columnSpan);
      const endColumnOffset = Math.round((startFraction + widthFraction) * layout.columnSpan);
      const columnIndex = layout.startColumn + startColumnOffset;
      const columnSpan = Math.max(1, endColumnOffset - startColumnOffset);
      const cell = worksheet.getCell(rowIndex + offsetSlots + 3, columnIndex);
      const content = getCellContent({ items: [item] });
      // Dane są umieszczane w natywnej figurze Excela, nie w scalonej komórce.
      // Pozostawiamy też bezpieczny odpowiednik w komórce: jeżeli środowisko
      // nie obsłuży warstwy figur, pobrany arkusz nadal zawiera pełne dane.
      const classStyle = getClassStyle();
      cell.value = content.value;
      cell.font = classStyle.font;
      cell.fill = classStyle.fill;
      cell.alignment = classStyle.alignment;
      cell.border = classStyle.border;
      exportShapes.push({ item, rowIndex, rowSpan, offsetSlots, columnIndex, columnSpan });

      // Wysokość wierszy pozostaje stała. Tekst figury jest dopasowywany
      // wewnątrz prostokąta i nie zmienia układu całej siatki planu.
    });
  });

  // Zajęcia są przedstawione jako prostokątne bloki: komórka startowa jest
  // scalana na czas trwania zajęć. Gdy w środku bloku rozpoczynają się inne
  // zajęcia, pozostawiamy osobne komórki — dzięki temu żadna informacja nie
  // zostaje usunięta przez scalenie.
  [].forEach((day, dayIndex) => {
    scheduleData.forEach((row, rowIndex) => {
      const cellData = row[day];
      if (!cellData?.items?.length) return;

      const requestedRowSpan = Math.max(
        cellData.rowSpan || 1,
        ...cellData.items.map((item) => item.durationRowSpan || item.rowSpan || 1),
      );
      const rowSpan = Math.min(requestedRowSpan, scheduleData.length - rowIndex);
      const hasOverlappingStart = Array.from({ length: Math.max(0, rowSpan - 1) }).some((_, offset) => (
        scheduleData[rowIndex + offset + 1]?.[day]?.items?.length > 0
      ));
      const cell = worksheet.getCell(rowIndex + 3, dayIndex + 2);

      if (rowSpan > 1 && !hasOverlappingStart) {
        worksheet.mergeCells(rowIndex + 3, dayIndex + 2, rowIndex + rowSpan + 2, dayIndex + 2);
        cell.border = blockBorder;
        return;
      }

      // Nakładające się bloki pozostają widoczne jako niezależne prostokąty.
      // Wysokość wiersza zapewnia miejsce na komplet ich danych.
      const content = getCellContent(cellData);
      const excelRow = worksheet.getRow(rowIndex + 3);
      excelRow.height = Math.max(excelRow.height || 18, content.lineCount * 14 + 8);
    });
  });

  const daySeparator = { style: 'thick', color: { argb: 'FF000000' } };
  dayLayouts.forEach((layout, layoutIndex) => {
    for (let rowNumber = 2; rowNumber <= scheduleData.length + 2; rowNumber += 1) {
      const edgeCell = worksheet.getCell(rowNumber, layout.startColumn + layout.columnSpan - 1);
      edgeCell.border = { ...edgeCell.border, right: daySeparator };
      if (layoutIndex === 0) {
        const startCell = worksheet.getCell(rowNumber, layout.startColumn);
        startCell.border = { ...startCell.border, left: daySeparator };
      }
    }
  });

  const hourSeparator = { style: 'thin', color: { argb: 'FF000000' } };
  scheduleData.forEach((row, rowIndex) => {
    if (!row.time.endsWith(':45')) return;
    const excelRow = worksheet.getRow(rowIndex + 3);
    for (let columnIndex = 1; columnIndex <= totalColumns; columnIndex += 1) {
      const cell = excelRow.getCell(columnIndex);
      cell.border = { ...cell.border, bottom: hourSeparator };
    }
  });

  const defaultFileName = `plan_zajec_${group === 'all' ? 'wszystkie' : 'gr_' + group}_semestr_${semester}`;
  const workbookBuffer = await workbook.xlsx.writeBuffer();
  let buffer = workbookBuffer;
  try {
    buffer = await addRectangleShapesToWorkbook(workbookBuffer, exportShapes);
  } catch (error) {
    console.warn('Nie udało się osadzić figur w eksporcie Excel. Użyto kompatybilnego układu komórek.', error);
  }
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = `${customFileName || defaultFileName}.xlsx`;
  link.click();
  URL.revokeObjectURL(downloadUrl);
};

const handleExportToPdf = async (scheduleData, daysOrder, dayLabelsMap, group, semester, customFileNameOrMeta, maybeMeta) => {
  const exportMeta = maybeMeta && typeof maybeMeta === 'object'
    ? maybeMeta
    : (customFileNameOrMeta && typeof customFileNameOrMeta === 'object' ? customFileNameOrMeta : {});
  if (!scheduleData || scheduleData.length === 0) {
    notifyExportStatus(exportMeta, 'Brak danych do wyeksportowania.');
    return;
  }

  const customFileName = typeof customFileNameOrMeta === 'string'
    ? customFileNameOrMeta
    : (typeof maybeMeta === 'string' ? maybeMeta : '');

  const title = buildExportTitle(exportMeta);
  const pdfDayLayouts = getScheduleExportLayouts(scheduleData, daysOrder);

  const escapePdfHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  if (typeof window === 'undefined') return;

  const pageWidth = 4200;
  const pageHeight = 2970;
  const margin = 60;
  const exportScale = pageWidth / 1190.55;

  const titleRowHeight = 24 * exportScale;
  const headerHeight = 22 * exportScale;
  const rowHeight = 9.5 * exportScale;
  const gridHeight = scheduleData.length * rowHeight;

  const tableTop = margin;
  const tableLeft = margin;
  const tableWidth = pageWidth - margin * 2;
  const tableRight = tableLeft + tableWidth;

  const timeColumnUnits = 8;
  const totalUnits = timeColumnUnits * 2 + pdfDayLayouts.reduce((sum, layout) => sum + layout.laneCount * 22.5, 0);
  const unitWidth = tableWidth / totalUnits;
  const timeColumnWidth = timeColumnUnits * unitWidth;

  const headerY = tableTop + titleRowHeight;
  const gridTop = headerY + headerHeight;

  let currentX = tableLeft + timeColumnWidth;
  pdfDayLayouts.forEach((layout) => {
    layout.dayX = currentX;
    layout.dayWidth = layout.laneCount * 22.5 * unitWidth;
    currentX += layout.dayWidth;
  });

  const svgParts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pageWidth}" height="${pageHeight}" viewBox="0 0 ${pageWidth} ${pageHeight}">`,
    `<style>text { font-family: Arial, "Helvetica Neue", Helvetica, sans-serif; }</style>`,
    '<rect width="100%" height="100%" fill="#fff"/>'
  ];

  // 1. Tytuł planu - scalona komórka z ramką, dokładnie jak w wierszu 1 arkusza kalkulacyjnego
  svgParts.push(`<rect x="${tableLeft}" y="${tableTop}" width="${tableWidth}" height="${titleRowHeight}" fill="#fff" stroke="#000" stroke-width="2"/>`);
  svgParts.push(`<text x="${tableLeft + tableWidth / 2}" y="${tableTop + titleRowHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${13 * exportScale}" font-weight="700" fill="#000">${escapePdfHtml(title)}</text>`);

  // 2. Nagłówki kolumn - wiersz 2 tabeli (Godzina, Dni, Godzina)
  // Lewa kolumna "Godzina"
  svgParts.push(`<rect x="${tableLeft}" y="${headerY}" width="${timeColumnWidth}" height="${headerHeight}" fill="#fff" stroke="#000" stroke-width="2"/>`);
  svgParts.push(`<text x="${tableLeft + timeColumnWidth / 2}" y="${headerY + headerHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${9 * exportScale}" font-weight="700" fill="#000">Godzina</text>`);

  // Prawa kolumna "Godzina"
  const rightTimeX = tableRight - timeColumnWidth;
  svgParts.push(`<rect x="${rightTimeX}" y="${headerY}" width="${timeColumnWidth}" height="${headerHeight}" fill="#fff" stroke="#000" stroke-width="2"/>`);
  svgParts.push(`<text x="${rightTimeX + timeColumnWidth / 2}" y="${headerY + headerHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${9 * exportScale}" font-weight="700" fill="#000">Godzina</text>`);

  // Nagłówki poszczególnych dni
  pdfDayLayouts.forEach((layout) => {
    const dayLabel = escapePdfHtml(dayLabelsMap[layout.day] || layout.day);
    svgParts.push(`<rect x="${layout.dayX}" y="${headerY}" width="${layout.dayWidth}" height="${headerHeight}" fill="#fff" stroke="#000" stroke-width="2"/>`);
    svgParts.push(`<text x="${layout.dayX + layout.dayWidth / 2}" y="${headerY + headerHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${11 * exportScale}" font-weight="700" fill="#000">${dayLabel}</text>`);
  });

  // 3. Wiersze siatki czasowej (komórki godzin po lewej i prawej stronie)
  scheduleData.forEach((row, rowIndex) => {
    const rowY = gridTop + rowIndex * rowHeight;
    const timeStr = escapePdfHtml(String(row.time || '').slice(0, 5));

    // Komórka czasu lewa
    svgParts.push(`<rect x="${tableLeft}" y="${rowY}" width="${timeColumnWidth}" height="${rowHeight}" fill="#fff" stroke="#000" stroke-width="1.2"/>`);
    svgParts.push(`<text x="${tableLeft + timeColumnWidth / 2}" y="${rowY + rowHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${8 * exportScale}" font-weight="700" fill="#000">${timeStr}</text>`);

    // Komórka czasu prawa
    svgParts.push(`<rect x="${rightTimeX}" y="${rowY}" width="${timeColumnWidth}" height="${rowHeight}" fill="#fff" stroke="#000" stroke-width="1.2"/>`);
    svgParts.push(`<text x="${rightTimeX + timeColumnWidth / 2}" y="${rowY + rowHeight / 2}" dominant-baseline="middle" text-anchor="middle" font-size="${8 * exportScale}" font-weight="700" fill="#000">${timeStr}</text>`);
  });

  // 4. Siatka tła dni - kropkowana kratownica jak w arkuszu kalkulacyjnym
  pdfDayLayouts.forEach((layout) => {
    svgParts.push(`<rect x="${layout.dayX}" y="${gridTop}" width="${layout.dayWidth}" height="${gridHeight}" fill="#fff"/>`);

    const gridColumnCount = layout.laneCount * 18;
    for (let column = 1; column < gridColumnCount; column += 1) {
      const lineX = layout.dayX + (layout.dayWidth * column) / gridColumnCount;
      svgParts.push(`<line x1="${lineX}" y1="${gridTop}" x2="${lineX}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="1.2" stroke-dasharray="2,3"/>`);
    }

    // Poziome linie kropkowane co 15 minut (dla slotów niebędących pełną godziną)
    scheduleData.forEach((row, rowIndex) => {
      if (rowIndex === scheduleData.length - 1) return;
      if (String(row.time || '').endsWith(':45')) return;
      const lineY = gridTop + (rowIndex + 1) * rowHeight;
      svgParts.push(`<line x1="${layout.dayX}" y1="${lineY}" x2="${layout.dayX + layout.dayWidth}" y2="${lineY}" stroke="#000" stroke-width="1.2" stroke-dasharray="2,3"/>`);
    });
  });

  // 5. Ciągłe linie oddzielające pełne godziny (na całej szerokości tabeli)
  scheduleData.forEach((row, rowIndex) => {
    if (!String(row.time || '').endsWith(':45')) return;
    const lineY = gridTop + (rowIndex + 1) * rowHeight;
    svgParts.push(`<line x1="${tableLeft}" y1="${lineY}" x2="${tableRight}" y2="${lineY}" stroke="#000" stroke-width="1.8"/>`);
  });

  // 6. Bloczki zajęć (prostokąty z danymi, takie same jak DrawingML w Excelu)
  const wrapSvgText = (value, maxChars) => {
    const result = [];
    let line = '';
    const words = String(value || '').split(/\s+/).filter(Boolean);
    for (const word of words) {
      if (!line) {
        if (word.length <= maxChars) {
          line = word;
        } else {
          for (let i = 0; i < word.length; i += maxChars) {
            const chunk = word.slice(i, i + maxChars);
            if (i + maxChars < word.length) {
              result.push(chunk);
            } else {
              line = chunk;
            }
          }
        }
      } else {
        const candidate = `${line} ${word}`;
        if (candidate.length <= maxChars) {
          line = candidate;
        } else {
          result.push(line);
          if (word.length <= maxChars) {
            line = word;
          } else {
            for (let i = 0; i < word.length; i += maxChars) {
              const chunk = word.slice(i, i + maxChars);
              if (i + maxChars < word.length) {
                result.push(chunk);
              } else {
                line = chunk;
              }
            }
          }
        }
      }
    }
    if (line) result.push(line);
    return result.length ? result : [''];
  };

  pdfDayLayouts.forEach((layout, layoutIndex) => {
    layout.placements.forEach(({ item, rowIndex, rowSpan, offsetSlots, startFraction, widthFraction }, blockIndex) => {
      const blockX = layout.dayX + startFraction * layout.dayWidth;
      const blockWidth = widthFraction * layout.dayWidth;
      const blockY = gridTop + (rowIndex + offsetSlots) * rowHeight;
      const blockHeight = rowSpan * rowHeight;
      const clipId = `block-clip-${layoutIndex}-${blockIndex}`;

      svgParts.push(`<defs><clipPath id="${clipId}"><rect x="${blockX + 1}" y="${blockY + 1}" width="${Math.max(1, blockWidth - 2)}" height="${Math.max(1, blockHeight - 2)}"/></clipPath></defs>`);
      svgParts.push(`<rect x="${blockX}" y="${blockY}" width="${blockWidth}" height="${blockHeight}" fill="#fff" stroke="#000" stroke-width="2"/>`);

      const padX = 8;
      const padY = 5;
      const innerWidth = Math.max(1, blockWidth - padX * 2);
      const innerHeight = Math.max(1, blockHeight - padY * 2);

      const shapeLines = getExportShapeLines(item);
      const allWrappedLines = [];
      shapeLines.forEach((line) => {
        const baseSize = (line.size / 100) * exportScale;
        const maxChars = Math.max(6, Math.floor(innerWidth / (baseSize * 0.54)));
        const wrapped = wrapSvgText(line.text, maxChars);
        wrapped.forEach((textChunk) => {
          allWrappedLines.push({
            text: textChunk,
            bold: Boolean(line.bold),
            baseSize,
            color: line.color,
            align: line.align || 'l',
          });
        });
      });

      // Autofit skalowanie, aby wszystkie linie zmieściły się w prostokącie zajęć (jak w Excelu)
      const baseTotalHeight = allWrappedLines.reduce((sum, line) => sum + line.baseSize * 1.18, 0);
      const fitScale = baseTotalHeight > innerHeight ? Math.max(0.55, innerHeight / baseTotalHeight) : 1;

      let baseline = blockY + padY;
      allWrappedLines.forEach((line) => {
        const effectiveSize = line.baseSize * fitScale;
        baseline += effectiveSize;
        const alignRight = line.align === 'r';
        const textX = alignRight ? blockX + blockWidth - padX : blockX + padX;
        const textAnchor = alignRight ? 'end' : 'start';
        svgParts.push(`<text clip-path="url(#${clipId})" x="${textX}" y="${baseline}" text-anchor="${textAnchor}" font-size="${effectiveSize.toFixed(1)}" ${line.bold ? 'font-weight="700"' : 'font-weight="400"'} fill="#${line.color}">${escapePdfHtml(line.text)}</text>`);
        baseline += effectiveSize * 0.18;
      });
    });
  });

  // 7. Grube pionowe linie oddzielające dni (od wiersza nagłówka do końca siatki)
  // Linia między kolumną "Godzina" a pierwszym dniem
  svgParts.push(`<line x1="${tableLeft + timeColumnWidth}" y1="${headerY}" x2="${tableLeft + timeColumnWidth}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="4.5"/>`);

  // Linie po prawej stronie każdego dnia
  pdfDayLayouts.forEach((layout) => {
    const edgeX = layout.dayX + layout.dayWidth;
    svgParts.push(`<line x1="${edgeX}" y1="${headerY}" x2="${edgeX}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="4.5"/>`);
  });

  // 8. Zewnętrzne obramowanie całej tabeli
  svgParts.push(`<line x1="${tableLeft}" y1="${tableTop}" x2="${tableRight}" y2="${tableTop}" stroke="#000" stroke-width="2.5"/>`);
  svgParts.push(`<line x1="${tableLeft}" y1="${gridTop + gridHeight}" x2="${tableRight}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="2.5"/>`);
  svgParts.push(`<line x1="${tableLeft}" y1="${tableTop}" x2="${tableLeft}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="2.5"/>`);
  svgParts.push(`<line x1="${tableRight}" y1="${tableTop}" x2="${tableRight}" y2="${gridTop + gridHeight}" stroke="#000" stroke-width="2.5"/>`);

  svgParts.push('</svg>');

  const defaultFileName = `plan_zajec_${group === 'all' ? 'wszystkie' : 'gr_' + group}_semestr_${semester}`;
  const finalFileName = `${customFileName || defaultFileName}.pdf`;

  try {
    await downloadPdfFromSvg(svgParts.join(''), finalFileName);
  } catch (error) {
    console.error('Błąd eksportu PDF:', error);
    notifyExportStatus(exportMeta, error?.message || 'Nie udało się pobrać planu w formacie PDF.');
  }
};

const getSemesterOptionLabel = (value) => {
  if (!value || value === 'all' || value === 'Wszystkie') {
    return 'Wszystkie';
  }

  const normalizedValue = String(value).trim();
  if (!normalizedValue) {
    return 'Wszystkie';
  }

  if (normalizedValue.includes('|')) {
    const [semesterPart = '', specializationPart = ''] = normalizedValue.split('|');
    const semesterValue = semesterPart.trim();
    const normalizedSpec = normalizeSpecializationValue(specializationPart);

    if (!semesterValue) {
      return normalizedSpec || 'Wariant';
    }

    if (!normalizedSpec || normalizedSpec === 'Ogólne' || normalizedSpec === '') {
      return `Semestr ${semesterValue}`;
    }

    return `Semestr ${semesterValue} / ${normalizedSpec}`;
  }

  return `Semestr ${normalizedValue}`;
};

const getPlanVariantLabel = (key) => {
  if (!key) return 'Plan';
  const { semester, specialization, studyMode } = parsePlanVariantKey(key);
  const semesterLabel = semester ? `Semestr ${semester}` : 'Semestr';

  if (!specialization || specialization === 'Ogólne') {
    return `${semesterLabel}${studyMode ? ` (${studyMode})` : ''}`;
  }

  return `${specialization}${studyMode ? ` (${studyMode})` : ''}`;
};

const getHeaderSpecializationAbbrev = ({ selectedPlanKey, selectedSpecializationFilter, semesterFilterValue, firstPlanKey }) => {
  const isAllSpec = (value) => {
    if (!value) return true;
    const normalized = String(value).trim();
    return normalized === 'all' || normalized === 'Wszystkie' || normalizeSpecializationValue(normalized) === 'Ogólne';
  };

  const resolvePrioritySpec = (specValue) => {
    const normalized = normalizeSpecializationValue(specValue);
    if (!normalized || isAllSpec(normalized)) return '';

    const parts = normalized.split('+').filter(Boolean);
    const priority = ['CTS', 'IOSI', 'ISP'];
    const found = priority.find((item) => parts.includes(item));
    return found || parts[0] || '';
  };

  if (!isAllSpec(selectedSpecializationFilter)) {
    const result = resolvePrioritySpec(selectedSpecializationFilter);
    if (result) return result;
  }

  if (selectedPlanKey && selectedPlanKey !== '__all__') {
    const { specialization } = parsePlanVariantKey(selectedPlanKey);
    const result = resolvePrioritySpec(specialization);
    if (result) return result;
  }

  if (semesterFilterValue && semesterFilterValue.includes('|')) {
    const [, spec = ''] = String(semesterFilterValue).split('|');
    const result = resolvePrioritySpec(spec);
    if (result) return result;
  }

  if (firstPlanKey) {
    const firstKey = firstPlanKey;
    if (firstKey.includes('|')) {
      const { specialization } = parsePlanVariantKey(firstKey);
      const result = resolvePrioritySpec(specialization);
      if (result) return result;
    }
  }

  return '';
};

const studyModeOptions = ['STAC', 'NSTAC'];
const polishWeekdaysOrder = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];

function ViewPlan({ user, plan = {}, stats, onClear, studyMode = 'STAC', initialSemester = null, hasPlanLoaded = true, manualPlanId = null, manualPlanKey = '', startManualEditing = false, onManualPlanChange, onPlanSemesterChange, onNavigateToPlan, savedPlans = [] }) {
  const readStoredValue = (key, fallback) => {
    if (typeof window === 'undefined') return fallback;
    const storedValue = window.sessionStorage.getItem(key);
    return storedValue || fallback;
  };

  // Wariant planu ręcznego jest dostępny już przy montowaniu (rodzic zmienia key),
  // więc filtry można zainicjować bez synchronizującego efektu.
  const manualPlanVariant = manualPlanId && manualPlanKey ? parsePlanVariantKey(manualPlanKey) : null;

  const [selectedSemesterFilter, setSelectedSemesterFilter] = useState(() => {
    if (manualPlanVariant?.semester) return String(manualPlanVariant.semester);
    const storedSemester = readStoredValue('planist:lastSemesterFilter', null);
    return storedSemester && storedSemester !== 'all' ? storedSemester : '1';
  });
  const [selectedStudyModeFilter, setSelectedStudyModeFilter] = useState(() => {
    if (manualPlanVariant?.studyMode) {
      const manualMode = normalizeStudyMode(manualPlanVariant.studyMode);
      if (studyModeOptions.includes(manualMode)) return manualMode;
    }
    const storedMode = readStoredValue('planist:lastStudyModeLabel', null);
    return storedMode && ['STAC', 'NSTAC'].includes(storedMode) ? storedMode : 'STAC';
  });
  const [selectedSpecializationFilter, setSelectedSpecializationFilter] = useState(() => {
    const specialization = manualPlanVariant?.specialization;
    return specialization && specialization !== 'Ogólne' ? specialization : 'all';
  });
  const [selectedPlanKey, setSelectedPlanKey] = useState(manualPlanId && manualPlanKey ? manualPlanKey : '');
  const [exportFileName, setExportFileName] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('all');
  const [selectedLecturerFilter, setSelectedLecturerFilter] = useState('all');
  const [selectedRoomFilter, setSelectedRoomFilter] = useState('all');
  const [isEditing, setIsEditing] = useState(Boolean(startManualEditing));
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [undoSaving, setUndoSaving] = useState(false);
  const undoSavingRef = useRef(false);
  const undoPlanIdentityRef = useRef('');
  const [editingPlanId, setEditingPlanId] = useState(manualPlanId ?? null);
  const [planEdits, setPlanEdits] = useState({});
  const [planOrderEdits, setPlanOrderEdits] = useState({});
  const [planCopies, setPlanCopies] = useState([]);
  const [dayOverrides, setDayOverrides] = useState([]);
  const [dayOverrideDate, setDayOverrideDate] = useState('');
  const [dayOverrideSource, setDayOverrideSource] = useState('friday');
  const [dayOverrideStatus, setDayOverrideStatus] = useState('');
  const [lecturerOptions, setLecturerOptions] = useState([]);
  const [clipboardEntry, setClipboardEntry] = useState(null);
  const [planComments, setPlanComments] = useState({});
  const [commentEditor, setCommentEditor] = useState(null);
  const [commentStatus, setCommentStatus] = useState('');
  const [commentSaving, setCommentSaving] = useState(false);
  const [moveSaving, setMoveSaving] = useState(false);
  const [editStatus, setEditStatus] = useState('');
  const [otherPlanConflictCheck, setOtherPlanConflictCheck] = useState(null);
  const [conflictRefreshKey, setConflictRefreshKey] = useState(0);
  const [conflictResolutionSuggestions, setConflictResolutionSuggestions] = useState({});
  const [resolvingConflictEntryKey, setResolvingConflictEntryKey] = useState('');
  const [activeConflictResolutionState, setActiveConflictResolution] = useState(null);
  const [conflictDialogOffset, setConflictDialogOffset] = useState({ x: 0, y: 0 });
  const conflictDialogDragRef = useRef(null);
  const [conflictResolutionMessage, setConflictResolutionMessage] = useState('');
  const [moveSuggestions, setMoveSuggestions] = useState(null);
  const [crossPlanOptions, setCrossPlanOptions] = useState([]);
  const [crossPlanSourceEntryId, setCrossPlanSourceEntryId] = useState('');
  const [crossPlanTargetPlanValue, setCrossPlanTargetPlanValue] = useState('');
  const [crossPlanTargetEntryId, setCrossPlanTargetEntryId] = useState('');
  const [crossPlanTargetEntries, setCrossPlanTargetEntries] = useState([]);
  const [crossPlanTargetDay, setCrossPlanTargetDay] = useState('');
  const [crossPlanTargetStartTime, setCrossPlanTargetStartTime] = useState('');
  const [crossPlanStatus, setCrossPlanStatus] = useState('');
  const [showCrossPlanSwap, setShowCrossPlanSwap] = useState(false);
  const pendingCrossPlanTargetEntryIdRef = useRef(null);
  const [crossPlanOptionsLoading, setCrossPlanOptionsLoading] = useState(false);
  const [crossPlanLoadedKey, setCrossPlanLoadedKey] = useState('');
  const [crossPlanSaving, setCrossPlanSaving] = useState(false);
  const [manualCourses, setManualCourses] = useState([]);
  const [manualRooms, setManualRooms] = useState([]);
  const [manualCourseId, setManualCourseId] = useState('');
  const [manualLecturerId, setManualLecturerId] = useState('');
  const [manualLecturerSchedule, setManualLecturerSchedule] = useState([]);
  const [manualLecturerAvailability, setManualLecturerAvailability] = useState({});
  const [scheduleLecturerAvailabilityById, setScheduleLecturerAvailabilityById] = useState({});
  const [manualLecturerInsightLoading, setManualLecturerInsightLoading] = useState(false);
  const [manualLecturerInsightError, setManualLecturerInsightError] = useState('');
  const [manualDayKey, setManualDayKey] = useState('monday');
  const [manualStartTime, setManualStartTime] = useState('08:00');
  const [manualDuration, setManualDuration] = useState(60);
  const [manualRoomId, setManualRoomId] = useState('');
  const [manualAdjacentEntryId, setManualAdjacentEntryId] = useState('');
  const [manualAdjacentSide, setManualAdjacentSide] = useState('after');
  const [manualEntrySaving, setManualEntrySaving] = useState(false);
  const [manualEntryStatus, setManualEntryStatus] = useState('');
  const [manuallyAddedCourseIds, setManuallyAddedCourseIds] = useState([]);
  const [manualErrorDialog, setManualErrorDialog] = useState('');
  const [manualClearSaving, setManualClearSaving] = useState(false);
  const [manualCatalogState, setManualCatalogState] = useState({ key: '', phase: 'idle' });
  const [manualPlanSwitching, setManualPlanSwitching] = useState(false);
  const [planSwitchStatus, setPlanSwitchStatus] = useState('');
  const [exportStatus, setExportStatus] = useState('');
  const [showObjectiveBreakdown, setShowObjectiveBreakdown] = useState(false);
  const isPlanner = String(user?.rola || user?.role || '').toLowerCase() === 'planista';
  const historyPlanId = manualPlanId || (isEditing ? editingPlanId : null);
  const historyPlanKey = manualPlanId ? manualPlanKey : selectedPlanKey;
  const historyPlanIdentity = historyPlanId ? `${historyPlanId}|${historyPlanKey}` : '';

  useEffect(() => {
    if (!showObjectiveBreakdown) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setShowObjectiveBreakdown(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showObjectiveBreakdown]);

  useEffect(() => {
    if (!activeConflictResolutionState) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !crossPlanSaving) {
        setActiveConflictResolution(null);
        setShowCrossPlanSwap(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeConflictResolutionState, crossPlanSaving]);

  const showPlanEditError = useCallback((message) => {
    if (manualPlanId || (isEditing && editingPlanId)) setManualErrorDialog(message);
  }, [manualPlanId, isEditing, editingPlanId, setManualErrorDialog]);

  const clearUndoHistory = () => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoCount(0);
    setRedoCount(0);
  };

  const pushUndoAction = (label, run) => {
    if (!historyPlanId) return;
    undoStackRef.current.push({ label, run, planId: String(historyPlanId), planKey: historyPlanKey });
    redoStackRef.current = [];
    setUndoCount(undoStackRef.current.length);
    setRedoCount(0);
  };

  useEffect(() => {
    if (undoPlanIdentityRef.current === historyPlanIdentity) return;
    undoStackRef.current = [];
    redoStackRef.current = [];
    setUndoCount(0);
    setRedoCount(0);
    undoPlanIdentityRef.current = historyPlanIdentity;
  }, [historyPlanIdentity]);

  const runHistoryAction = async (sourceStack, destinationStack, statusPrefix, errorPrefix) => {
    if (undoSavingRef.current) return;
    const action = sourceStack[sourceStack.length - 1];
    if (!action) return;
    if (action.planId !== String(historyPlanId) || action.planKey !== historyPlanKey) {
      clearUndoHistory();
      return;
    }

    undoSavingRef.current = true;
    setUndoSaving(true);
    try {
      const inverseRun = await action.run();
      if (sourceStack[sourceStack.length - 1] === action) {
        sourceStack.pop();
        destinationStack.push({ ...action, run: inverseRun });
        setUndoCount(undoStackRef.current.length);
        setRedoCount(redoStackRef.current.length);
      }
      const status = `${statusPrefix}: ${action.label}.`;
      setManualEntryStatus(status);
      setEditStatus(status);
    } catch (error) {
      const message = error.message || `${errorPrefix}: ${action.label}.`;
      setManualEntryStatus(message);
      setEditStatus(message);
      showPlanEditError(message);
    } finally {
      undoSavingRef.current = false;
      setUndoSaving(false);
    }
  };

  const handleUndoLastChange = () => runHistoryAction(
    undoStackRef.current,
    redoStackRef.current,
    'Cofnięto',
    'Nie udało się cofnąć zmiany'
  );

  const handleRedoLastChange = () => runHistoryAction(
    redoStackRef.current,
    undoStackRef.current,
    'Przywrócono',
    'Nie udało się przywrócić zmiany'
  );

  const createManualEntryDeleteAction = (label, planId, planKey, entryId, entryData) => async () => {
    await apiFetch(`/plan/${planId}/manual-entry/${entryId}`, { method: 'DELETE' });
    setPlanCopies((current) => current.filter((copy) => Number(copy.entry.planEntryId) !== Number(entryId)));
    return createManualEntryRestoreAction(label, planId, planKey, entryData);
  };

  const createManualEntryRestoreAction = (label, planId, planKey, entryData) => async () => {
    const restored = await apiFetch(`/plan/${planId}/manual-entry`, {
      method: 'POST',
      body: JSON.stringify({ ...entryData, planKey }),
    });
    setPlanCopies((current) => [...current, { planId, planKey, entry: restored.entry }]);
    return createManualEntryDeleteAction(label, planId, planKey, restored.entry.planEntryId, entryData);
  };

  const createPlanCopyDeleteAction = (label, planId, planKey, entryId, copyData) => async () => {
    await apiFetch(`/plan/${planId}/copy/${entryId}`, { method: 'DELETE' });
    setPlanCopies((current) => current.filter((copy) => Number(copy.entry.planEntryId) !== Number(entryId)));
    return createPlanCopyAction(label, planId, planKey, copyData);
  };

  const createPlanCopyAction = (label, planId, planKey, copyData) => async () => {
    const result = await apiFetch(`/plan/${planId}/copy`, {
      method: 'POST',
      body: JSON.stringify(copyData),
    });
    setPlanCopies((current) => [...current, { planId, planKey, entry: result.entry }]);
    return createPlanCopyDeleteAction(label, planId, planKey, result.entry.planEntryId, copyData);
  };

  const createMoveAction = (planId, courseId, planEntryId, from, to) => async () => {
    const movedEntry = await apiFetch(`/plan/${planId}/move`, {
      method: 'PUT',
      body: JSON.stringify({
        courseId,
        planEntryId,
        previousDay: from.day,
        previousStartTime: from.startTime,
        day: to.day,
        startTime: to.startTime,
      }),
    });
    setPlanEdits((current) => ({
      ...current,
      [planEntryId ?? courseId]: {
        ...(current[planEntryId ?? courseId] || {}),
        day: movedEntry.day,
        time: movedEntry.time,
      },
    }));
    return createMoveAction(planId, courseId, planEntryId, to, from);
  };

  const applySwapResult = (result, displayEntryKeys) => {
    setPlanEdits((current) => ({
      ...current,
      ...Object.fromEntries(result.entries.map((entry, index) => [
        displayEntryKeys[index] ?? entry.planEntryId,
        { day: entry.day, time: entry.time },
      ])),
    }));
    setPlanOrderEdits((current) => ({
      ...current,
      ...Object.fromEntries(result.entries.map((entry, index) => [
        displayEntryKeys[index] ?? entry.planEntryId,
        null,
      ])),
    }));
  };

  const applyCrossPlanSwapResult = (result, sourcePlanId, targetPlanId) => {
    const sourceResult = result.entries.find((entry) => String(entry.planId) === String(sourcePlanId));
    const targetResult = result.entries.find((entry) => String(entry.planId) === String(targetPlanId));
    if (sourceResult) {
      setPlanEdits((current) => ({
        ...current,
        [sourceResult.planEntryId]: { day: sourceResult.day, time: sourceResult.time },
      }));
    }
    if (targetResult) {
      setCrossPlanTargetEntries((current) => current.map((entry) => (
        Number(entry.planEntryId) === Number(targetResult.planEntryId)
          ? { ...entry, day: targetResult.day, time: targetResult.time }
          : entry
      )));
    }
  };

  const createCrossPlanSwapAction = (
    sourcePlanId,
    sourcePlanKey,
    targetPlanId,
    targetPlanKey,
    sourcePlanEntryId,
    targetPlanEntryId,
    destinations,
    reverseDestinations
  ) => async () => {
    const result = await apiFetch(`/plan/${sourcePlanId}/swap-between-plans`, {
      method: 'PUT',
      body: JSON.stringify({
        otherPlanId: targetPlanId,
        sourcePlanKey,
        targetPlanKey,
        sourcePlanEntryId,
        targetPlanEntryId,
        ...destinations,
      }),
    });
    applyCrossPlanSwapResult(result, sourcePlanId, targetPlanId);
    return createCrossPlanSwapAction(
      sourcePlanId,
      sourcePlanKey,
      targetPlanId,
      targetPlanKey,
      sourcePlanEntryId,
      targetPlanEntryId,
      reverseDestinations,
      destinations
    );
  };

  const createBatchMoveAction = (planId, planEntryIds, displayEntryKeys, destinations, reverseDestinations) => async () => {
    const result = await apiFetch(`/plan/${planId}/move-together`, {
      method: 'PUT',
      body: JSON.stringify({ planEntryIds, destinations }),
    });
    applySwapResult(result, displayEntryKeys);
    return createBatchMoveAction(planId, planEntryIds, displayEntryKeys, reverseDestinations, destinations);
  };

  const createEntryDetailsAction = (planId, entry, fields, from, to) => async () => {
    const itemKey = entry.planEntryId ?? entry.courseId;
    const changes = {};
    if (fields.includes('comment')) changes.comment = to.comment;
    if (fields.includes('type')) changes.type = to.type;
    if (fields.includes('lecturer')) changes.lecturerId = to.lecturerId;
    if (fields.includes('group')) changes.group = to.group;
    if (fields.includes('room')) changes.roomId = to.roomId ?? null;
    await apiFetch(`/plan/${planId}/details`, {
      method: 'PUT',
      body: JSON.stringify({
        courseId: entry.courseId,
        planEntryId: entry.planEntryId,
        planKey: entry.planKey,
        day: entry.day,
        startTime: entry.startTime,
        changes,
      }),
    });
    if (fields.includes('comment')) {
      setPlanComments((current) => ({ ...current, [itemKey]: to.comment }));
    }
    if (fields.includes('group') && from.group !== to.group) {
      setSelectedGroup('all');
    }
    setPlanEdits((current) => ({
      ...current,
      [itemKey]: {
        ...(current[itemKey] || {}),
        ...(fields.includes('type') ? { type: to.type } : {}),
        ...(fields.includes('lecturer') ? { lecturer: to.lecturer, lecturerId: to.lecturerId } : {}),
        ...(fields.includes('group') ? { group: to.group } : {}),
        ...(fields.includes('room') ? { room: to.room, roomId: to.roomId ?? null } : {}),
      },
    }));
    return createEntryDetailsAction(planId, entry, fields, to, from);
  };

  const handleEditToggle = async () => {
    if (isEditing) {
      setIsEditing(false);
      setClipboardEntry(null);
      setEditStatus('');
      return;
    }

    if (manualPlanId) {
      setIsEditing(true);
      setEditStatus('Dodawaj zajęcia z katalogu i przypisuj je do wybranych terminów.');
      return;
    }

    try {
      const [planList, planOptions] = await Promise.all([
        apiFetch('/plan/list?currentOnly=true'),
        apiFetch('/plan/options'),
      ]);
      setCrossPlanOptions(planList);
      const matchingPlan = planList.find((entry) => entry.planKey === selectedPlanKey)
        || planList.find((entry) => planKeys.includes(entry.planKey));
      if (!matchingPlan?.planId) {
        setEditStatus('Nie znaleziono zapisanego planu do edycji.');
        return;
      }

      if (!selectedPlanKey || selectedPlanKey === '__all__') {
        setSelectedPlanKey(matchingPlan.planKey);
      }
      setEditingPlanId(matchingPlan.planId);
      setLecturerOptions(planOptions.lecturerOptions || []);
      setManualRooms(planOptions.roomOptions || []);
      setIsEditing(true);
      setEditStatus('Przeciągnij zajęcia na wolne pole planu.');
    } catch (error) {
      setEditStatus(error.message || 'Nie udało się przygotować edycji planu.');
    }
  };

  const handleCopyEntry = (entry) => {
    setClipboardEntry(entry);
    setMoveSuggestions(null);
    setEditStatus(`Skopiowano bloczek „${entry.name}”. Kliknij puste pole lub naciśnij Ctrl+V.`);
  };

  const handlePasteEntry = async (entry, day, startTime) => {
    setEditStatus('Zapisywanie kopii zajęć...');
    try {
      const result = await apiFetch(`/plan/${editingPlanId}/copy`, {
        method: 'POST',
        body: JSON.stringify({
          courseId: entry.courseId,
          planEntryId: entry.planEntryId,
          previousDay: entry.day,
          previousStartTime: entry.startTime,
          day,
          startTime,
          planKey: selectedPlanKey === '__all__' ? null : selectedPlanKey,
        }),
      });
      setPlanCopies((current) => [...current, {
        planId: editingPlanId,
        planKey: selectedPlanKey,
        entry: result.entry,
      }]);
      if (editingPlanId) {
        const planId = editingPlanId;
        const copyData = {
          courseId: entry.courseId,
          planEntryId: entry.planEntryId,
          previousDay: entry.day,
          previousStartTime: entry.startTime,
          day,
          startTime,
          planKey: selectedPlanKey === '__all__' ? null : selectedPlanKey,
        };
        pushUndoAction(
          'dodanie kopii zajęć',
          createPlanCopyDeleteAction('dodanie kopii zajęć', planId, selectedPlanKey, result.entry.planEntryId, copyData)
        );
      }
      setMoveSuggestions(null);
      setEditStatus('Wklejono kopię zajęć.');
    } catch (error) {
      const message = error.message || 'Nie udało się skopiować zajęć.';
      setMoveSuggestions({
        entry,
        action: 'copy',
        options: getAvailableMoveSuggestions(entry, day, startTime, { day, startTime }),
      });
      setEditStatus(message);
      showPlanEditError(message);
    }
  };

  const handleAddManualEntry = async (event) => {
    event.preventDefault();
    const targetPlanId = manualPlanId || editingPlanId;
    const targetPlanKey = manualPlanId ? manualPlanKey : selectedPlanKey;
    if (!targetPlanId || !targetPlanKey || targetPlanKey === '__all__' || !manualCourseId) return;
    let resolvedStartTime = manualStartTime;
    const adjacentEntryIdValue = Number(manualAdjacentEntryId);
    const adjacentEntryId = Number.isSafeInteger(adjacentEntryIdValue)
      && adjacentEntryIdValue > 0
      ? adjacentEntryIdValue
      : null;
    let adjacentTo = null;
    if (adjacentEntryId != null) {
      const targetEntry = planWithCopies.find((entry) => (
        Number(entry.planEntryId) === adjacentEntryId
        && normalizePlanDay(entry.day) === normalizePlanDay(dayLabels[manualDayKey])
      ));
      if (!targetEntry) {
        setManualEntryStatus('Nie znaleziono wskazanych zajęć sąsiednich.');
        showPlanEditError('Nie znaleziono wskazanych zajęć sąsiednich.');
        return;
      }
      const targetRange = getPlanTimeRange(getCurrentMoveEntry(targetEntry).time);
      const duration = Number(manualDuration);
      if (targetRange.start == null || targetRange.end == null || !Number.isFinite(duration)) {
        setManualEntryStatus('Nie można ustalić terminów zajęć sąsiednich.');
        showPlanEditError('Nie można ustalić terminów zajęć sąsiednich.');
        return;
      }
      adjacentTo = {
        day: targetEntry.day,
        startTime: formatTime(targetRange.start),
        endTime: formatTime(targetRange.end),
      };
      resolvedStartTime = manualAdjacentSide === 'before'
        ? formatTime(targetRange.start - duration - 15)
        : formatTime(targetRange.end + 15);
      const resolvedMinutes = getPlanTimeRange(`${resolvedStartTime} - ${resolvedStartTime}`).start;
      if (resolvedMinutes == null || resolvedMinutes < 7 * 60
        || resolvedMinutes + duration > 21 * 60) {
        setManualEntryStatus('Brak miejsca obok wskazanych zajęć z 15-minutową przerwą.');
        showPlanEditError('Brak miejsca obok wskazanych zajęć z 15-minutową przerwą.');
        return;
      }
    }
    setManualEntrySaving(true);
    setManualEntryStatus('');
    try {
      const result = await apiFetch(`/plan/${targetPlanId}/manual-entry`, {
        method: 'POST',
        body: JSON.stringify({
          courseId: Number(manualCourseId),
          day: dayLabels[manualDayKey],
          startTime: resolvedStartTime,
          duration: Number(manualDuration),
          roomId: manualRoomId || null,
          planKey: targetPlanKey,
          adjacentToPlanEntryId: adjacentEntryId,
          adjacentTo,
        }),
      });
      setPlanCopies((current) => [...current, { planId: targetPlanId, planKey: targetPlanKey, entry: result.entry }]);
      const addedCourseId = Number(manualCourseId);
      if (manualPlanId) {
        const entryData = {
          courseId: addedCourseId,
          day: dayLabels[manualDayKey],
          startTime: resolvedStartTime,
          duration: Number(manualDuration),
          roomId: manualRoomId || null,
        };
        pushUndoAction(
          'dodanie zajęć',
          createManualEntryDeleteAction('dodanie zajęć', targetPlanId, targetPlanKey, result.entry.planEntryId, entryData)
        );
      } else {
        setManuallyAddedCourseIds((current) => [...new Set([...current, `${targetPlanId}|${addedCourseId}`])]);
      }
      setManualEntryStatus(`Dodano „${result.entry.name}” do planu.${result.synchronized ? ' Zsynchronizowano również plany pozostałych kierunków.' : ''}`);
      setManualCourseId('');
      setManualAdjacentEntryId('');
    } catch (error) {
      const message = error.message || 'Nie udało się dodać zajęć.';
      setManualEntryStatus(message);
      showPlanEditError(message);
    } finally {
      setManualEntrySaving(false);
    }
  };

  const handleRemoveManualEntry = async (entry) => {
    if (!manualPlanId || entry.planEntryId == null) return;
    setManualEntryStatus('Usuwanie zajęć...');
    try {
      const result = await apiFetch(`/plan/${manualPlanId}/manual-entry/${entry.planEntryId}`, { method: 'DELETE' });
      setPlanCopies((current) => current.filter((copy) => Number(copy.entry.planEntryId) !== Number(entry.planEntryId)));
      const { start, end } = getPlanTimeRange(entry.time);
      if (start != null && end != null) {
        const planId = manualPlanId;
        const planKey = manualPlanKey;
        const removedEntry = {
          courseId: Number(entry.courseId),
          day: entry.day,
          startTime: formatTime(start),
          duration: end - start,
          roomId: entry.roomId ?? null,
        };
        pushUndoAction(
          'usunięcie zajęć',
          createManualEntryRestoreAction('usunięcie zajęć', planId, planKey, removedEntry)
        );
      }
      setManualEntryStatus(`Usunięto „${entry.name}” z planu.${result.synchronized ? ' Usunięto też z planów pozostałych kierunków.' : ''}`);
    } catch (error) {
      const message = error.message || 'Nie udało się usunąć zajęć.';
      setManualEntryStatus(message);
      showPlanEditError(message);
    }
  };

    const handleClearManualPlan = async ({ skipConfirm = false} = {}) => {
    if (!manualPlanId || !manualPlanKey) return;

    // Zapamiętaj wpisy i ich kolejność PRZED usunięciem, aby móc je przywrócić.
    const entriesBefore = planWithCopies
      .filter((entry) => entry.planEntryId != null)
      .map((entry) => {
        const { start, end } = getPlanTimeRange(entry.time);
        const duration = (start != null && end != null && end > start)
          ? end - start
          : Number(entry.duration) || 90;
        return {
          courseId: Number(entry.courseId ?? entry.sourceId ?? entry.id),
          day: entry.day,
          startTime: start != null ? formatTime(start) : (entry.sourceStart || '08:00'),
          duration,
          roomId: entry.roomId ?? null,
        };
      });
    const editsBefore = { ...planEdits };
    const commentsBefore = { ...planComments };

    if (!skipConfirm && typeof window !== 'undefined') {
      const count = entriesBefore.length;
      const message = count > 0
        ? `Czy na pewno wyczyścić wszystkie zajęcia z tego planu ręcznego? (${count} ${count === 1 ? 'wpis' : 'wpisów'}). Będzie można je przywrócić funkcją „Cofnij zmianę”.`
        : 'Czy na pewno wyczyścić wszystkie zajęcia z tego planu ręcznego?';
      if (!window.confirm(message)) return;
    }

    setManualClearSaving(true);
    setManualEntryStatus('Czyszczenie planu...');
    try {
      const result = await apiFetch(`/plan/${manualPlanId}/manual-entries`, {
        method: 'DELETE',
        body: JSON.stringify({ planKey: manualPlanKey }),
      });
      const [semester, , studyMode = 'STAC'] = manualPlanKey.split('|');
      onManualPlanChange?.({ result, semester, studyMode });
      setPlanCopies((current) => current.filter((copy) => String(copy.planId) !== String(manualPlanId)));
      setPlanEdits({});
      setPlanComments({});
      setClipboardEntry(null);
      setMoveSuggestions(null);
      setManualCourseId('');

      // Przygotuj akcję przywracającą wszystkie wpisy pojedynczo.
      if (entriesBefore.length > 0) {
        const planId = manualPlanId;
        const planKey = manualPlanKey;
        const clearAgain = () => handleClearManualPlan({skipConfirm: true});
        pushUndoAction(
          `wyczyszczenie planu (${entriesBefore.length} ${entriesBefore.length === 1 ? 'wpis' : 'wpisów'})`,
          async () => {
            for (const entry of entriesBefore) {
              await apiFetch(`/plan/${planId}/manual-entry`, {
                method: 'POST',
                body: JSON.stringify({ ...entry, planKey }),
              });
            }
            // Przywróć lokalne edycje i komentarze.
            setPlanEdits(editsBefore);
            setPlanComments(commentsBefore);
            // Odśwież plan z serwera, aby zsynchronizować planCopies.
            try {
              const refreshed = await apiFetch(`/plan/structured/${planId}?planKey=${encodeURIComponent(planKey)}`);
              const refreshedPlans = refreshed?.results || refreshed?.plan || refreshed || {};
              onManualPlanChange?.({ result: { plan: refreshedPlans }, semester, studyMode });
            } catch (refreshError) {
              console.warn('Nie udało się odświeżyć planu po przywróceniu.', refreshError);
            }
            return clearAgain;
          }
        );
      } else {
        clearUndoHistory();
      }

      const status = `Wyczyszczono zajęcia z planu.${result.synchronized ? ' Usunięto też wspólne wykłady z planów pozostałych kierunków.' : ''}`;
      setManualEntryStatus(status);
      setEditStatus(status);
    } catch (error) {
      const message = error.message || 'Nie udało się wyczyścić planu.';
      setManualEntryStatus(message);
      showPlanEditError(message);
    } finally {
      setManualClearSaving(false);
    }
  };

  const getEntryConflicts = (
    entry,
    targetDay,
    targetStartTime,
    targetEndTime = null,
    ignoredEntries = []
  ) => {
    const targetDayKey = resolvePlanDayKey(targetDay);
    const currentEntries = planWithCopies.map((candidate) => {
      const itemId = candidate.courseId ?? candidate.sourceId ?? candidate.id ?? candidate.zajecia_id;
      const itemKey = candidate.planEntryId ?? itemId;
      return { ...candidate, ...(planEdits[itemKey] || {}) };
    });
    const findEntry = currentEntries.find((candidate) => entry.planEntryId != null
      ? Number(candidate.planEntryId) === Number(entry.planEntryId)
      : normalizePlanCourseId(candidate.courseId ?? candidate.sourceId ?? candidate.id)
          === normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id)
        && normalizePlanDay(candidate.day) === normalizePlanDay(entry.day)
        && String(candidate.time || '').startsWith(entry.startTime));
    const movingItem = findEntry || entry;
    const sourceRange = getPlanTimeRange(movingItem.time);
    const targetStart = getPlanTimeRange(`${targetStartTime} - ${targetStartTime}`).start;
    if (sourceRange.start == null || sourceRange.end == null || targetStart == null) return [];
    const requestedEnd = targetEndTime == null
      ? null
      : getPlanTimeRange(`${targetEndTime} - ${targetEndTime}`).start;
    const targetEnd = requestedEnd ?? targetStart + sourceRange.end - sourceRange.start;
    return currentEntries.flatMap((candidate) => {
      const sameEntry = entry.planEntryId != null
        ? Number(candidate.planEntryId) === Number(entry.planEntryId)
        : normalizePlanCourseId(candidate.courseId ?? candidate.sourceId ?? candidate.id)
            === normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id)
          && normalizePlanDay(candidate.day) === normalizePlanDay(entry.day)
          && String(candidate.time || '').startsWith(entry.startTime);
      const ignoredEntry = ignoredEntries.some((ignored) => (
        ignored.planEntryId != null && candidate.planEntryId != null
          ? Number(ignored.planEntryId) === Number(candidate.planEntryId)
          : normalizePlanCourseId(ignored.courseId ?? ignored.sourceId ?? ignored.id)
              === normalizePlanCourseId(candidate.courseId ?? candidate.sourceId ?? candidate.id)
            && normalizePlanDay(ignored.day) === normalizePlanDay(candidate.day)
            && normalizePlanTime(ignored.time) === normalizePlanTime(candidate.time)
      ));
      const candidateDayKey = resolvePlanDayKey(candidate.day);
      const sameDay = targetDayKey && candidateDayKey
        ? targetDayKey === candidateDayKey
        : normalizePlanDay(candidate.day) === normalizePlanDay(targetDay);
      if (sameEntry || ignoredEntry || !sameDay) return [];
      if (!haveOverlappingScheduleOccurrences(movingItem, candidate)) return [];

      const candidateRange = getPlanTimeRange(candidate.time);
      if (candidateRange.start == null || candidateRange.end == null
        || Math.max(targetStart, candidateRange.start) >= Math.min(targetEnd, candidateRange.end)) return [];
      const resources = getSharedPlanResources(movingItem, candidate)
        .filter((resource) => !manualPlanId || ['prowadzący', 'grupa', 'sala', 'studenci'].includes(resource));
      return resources.length > 0 ? [{ candidate, resources }] : [];
    });
  };

  const getCurrentMoveEntry = (entry) => {
    const source = planWithCopies.find((candidate) => entry.planEntryId != null
      ? Number(candidate.planEntryId) === Number(entry.planEntryId)
      : normalizePlanCourseId(candidate.courseId ?? candidate.sourceId ?? candidate.id)
          === normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id)
        && normalizePlanDay(candidate.day) === normalizePlanDay(entry.day)
        && String(candidate.time || '').startsWith(entry.startTime));
    if (!source) return entry;
    const itemId = source.courseId ?? source.sourceId ?? source.id ?? source.zajecia_id;
    return { ...source, ...(planEdits[source.planEntryId ?? itemId] || {}) };
  };

  const getAvailableMoveSuggestions = (
    entry,
    preferredDay = '',
    preferredStartTime = '',
    excludedLocation = null,
    ignoredEntries = [],
    reservedEntries = []
  ) => {
    const source = planWithCopies.find((candidate) => entry.planEntryId != null
      ? Number(candidate.planEntryId) === Number(entry.planEntryId)
      : String(candidate.courseId ?? candidate.sourceId ?? candidate.id) === String(entry.courseId)
        && candidate.day === entry.day
        && String(candidate.time || '').startsWith(entry.startTime));
    const sourceId = source?.courseId ?? source?.sourceId ?? source?.id ?? source?.zajecia_id;
    const fullEntry = source
      ? { ...source, ...(planEdits[source.planEntryId ?? sourceId] || {}) }
      : entry;
    const range = getPlanTimeRange(fullEntry.time);
    const duration = range.end - range.start;
    if (!Number.isFinite(duration) || duration <= 0) return [];
    const originalDay = resolvePlanDayKey(fullEntry.day);
    const originalStartTime = range.start == null ? null : formatTime(range.start);
    const preferredDayKey = resolvePlanDayKey(preferredDay) || Object.keys(dayLabels).find((dayKey) => normalizePlanDay(dayLabels[dayKey]) === normalizePlanDay(preferredDay));
    const preferredDayIndex = Math.max(0, moveDayOptions.indexOf(preferredDayKey));
    const preferredMinutes = getPlanTimeRange(`${preferredStartTime} - ${preferredStartTime}`).start ?? range.start;
    const options = [];
    for (const dayKey of moveDayOptions) {
      for (let minutes = 7 * 60; minutes + duration <= 21 * 60; minutes += 15) {
        const startTime = formatTime(minutes);
        if (dayKey === originalDay && startTime === originalStartTime) continue;
        if (excludedLocation
          && normalizePlanDay(dayLabels[dayKey]) === normalizePlanDay(excludedLocation.day)
          && startTime === excludedLocation.startTime) continue;
        const targetEnd = minutes + duration;
        const conflictsWithReserved = reservedEntries.some((reserved) => {
          if (normalizePlanDay(reserved.day) !== normalizePlanDay(dayLabels[dayKey])) return false;
          if (!haveOverlappingScheduleOccurrences(entry, reserved)) return false;
          const reservedRange = getPlanTimeRange(reserved.time);
          if (reservedRange.start == null || reservedRange.end == null
            || Math.max(minutes, reservedRange.start) >= Math.min(targetEnd, reservedRange.end)) return false;
          const sharedResources = getSharedPlanResources(fullEntry, reserved)
            .filter((resource) => !manualPlanId || ['prowadzący', 'grupa', 'sala', 'studenci'].includes(resource));
          return sharedResources.length > 0;
        });
        if (!conflictsWithReserved
          && getEntryConflicts(
            entry,
            dayLabels[dayKey],
            startTime,
            null,
            ignoredEntries
          ).length === 0) {
          const dayDistance = Math.abs(moveDayOptions.indexOf(dayKey) - preferredDayIndex);
          options.push({ dayKey, startTime, score: dayDistance * 24 * 60 + Math.abs(minutes - preferredMinutes) });
        }
      }
    }
    const optionsByDay = new Map(
      moveDayOptions.map((dayKey) => [
        dayKey,
        options
          .filter((option) => option.dayKey === dayKey)
          .sort((left, right) => left.score - right.score),
      ])
    );
    const orderedDays = moveDayOptions
      .filter((dayKey) => optionsByDay.get(dayKey).length > 0)
      .sort((left, right) => {
        if (left === preferredDayKey) return 1;
        if (right === preferredDayKey) return -1;
        return optionsByDay.get(left)[0].score - optionsByDay.get(right)[0].score;
      });
    const suggestions = [];
    for (let optionIndex = 0; suggestions.length < 10; optionIndex += 1) {
      let addedOption = false;
      for (const dayKey of orderedDays) {
        const option = optionsByDay.get(dayKey)[optionIndex];
        if (!option) continue;
        suggestions.push({ dayKey, startTime: option.startTime });
        addedOption = true;
        if (suggestions.length === 10) break;
      }
      if (!addedOption) break;
    }
    return suggestions;
  };

  const handleMoveEntry = async (entry, dayKey, startTime, targetLane, {
    validateConflictResolution = false,
    planKey: requestedPlanKey,
  } = {}) => {
    const targetDay = dayLabels[resolvePlanDayKey(dayKey) || dayKey] || dayLabels[dayKey] || String(dayKey || '');
    const targetPlanId = manualPlanId || editingPlanId;
    const movingItem = getCurrentMoveEntry(entry);
    const sourceRange = getPlanTimeRange(movingItem.time);
    const resolvedStartTime = startTime;
    setMoveSuggestions(null);
    setEditStatus('Zapisywanie zmiany...');
    try {
      if (!targetPlanId) {
        throw new Error('Nie znaleziono planu do zapisania zmiany.');
      }
      if (!isDropWithinSchedule(resolvedStartTime, sourceRange.end - sourceRange.start)) {
        throw new Error('Zajęcia muszą mieścić się w zakresie godzin planu (07:00–21:00).');
      }
      const movedEntry = await apiFetch(`/plan/${targetPlanId}/move`, {
        method: 'PUT',
        body: JSON.stringify({
          courseId: movingItem.courseId ?? movingItem.sourceId ?? entry.courseId,
          planEntryId: movingItem.planEntryId ?? entry.planEntryId,
          previousDay: movingItem.day,
          previousStartTime: sourceRange.start == null
            ? entry.startTime
            : formatTime(sourceRange.start),
          sourceLane: movingItem.sourceLane ?? entry.sourceLane,
          targetLane,
          day: targetDay,
          startTime: resolvedStartTime,
          planKey: requestedPlanKey || (manualPlanId ? manualPlanKey : selectedPlanKey),
          ...(validateConflictResolution ? { validateConflictResolution: true } : {}),
        }),
      });
      setPlanEdits((current) => ({
        ...current,
        [entry.planEntryId ?? entry.courseId]: {
          day: movedEntry.day,
          time: movedEntry.time,
          manualLane: movedEntry.manualLane,
        },
      }));
      setPlanOrderEdits((current) => ({
        ...current,
        [entry.planEntryId ?? entry.courseId]: null,
      }));
      if (targetPlanId) {
        const planId = targetPlanId;
        const courseId = movingItem.courseId ?? movingItem.sourceId ?? entry.courseId;
        const planEntryId = movingItem.planEntryId ?? entry.planEntryId;
        const previousDay = movingItem.day;
        const previousStartTime = sourceRange.start == null ? null : formatTime(sourceRange.start);
        if (previousDay && previousStartTime) {
          pushUndoAction(
            'przeniesienie zajęć',
            createMoveAction(
              planId,
              courseId,
              planEntryId,
              { day: movedEntry.day, startTime: String(movedEntry.time || '').split(' - ')[0] },
              { day: previousDay, startTime: previousStartTime }
            )
          );
        }
      }
      setMoveSuggestions(null);
      refreshOtherPlanConflicts();
      setEditStatus(`Zapisano nowy termin zajęć.${movedEntry.synchronized ? ' Termin wspólnego wykładu zaktualizowano też w planach pozostałych kierunków.' : ''}`);
      return true;
    } catch (error) {
      const message = error.message || 'Nie udało się przenieść zajęć.';
      setMoveSuggestions({
        entry,
        action: 'move',
        options: getAvailableMoveSuggestions(entry, targetDay, resolvedStartTime, {
          day: targetDay,
          startTime: resolvedStartTime,
        }),
      });
      setEditStatus(message);
      showPlanEditError(message);
      return false;
    }
  };

  const handleAtomicRelocation = async (
    relocation,
    blockerDestination,
    { randomizeBlocker = false } = {}
  ) => {
    const targetPlanId = manualPlanId || editingPlanId;
    const { movingEntry, blocker, targetDay, targetStartTime } = relocation;
    if (!targetPlanId || movingEntry.planEntryId == null || blocker.planEntryId == null
      || (!randomizeBlocker && !blockerDestination)) {
      const message = 'Nie można jednoznacznie wskazać obu bloczków do jednoczesnego przeniesienia.';
      setEditStatus(message);
      showPlanEditError(message);
      return;
    }
    const movingRange = getPlanTimeRange(movingEntry.time);
    const blockerRange = getPlanTimeRange(blocker.time);
    if (movingRange.start == null || blockerRange.start == null) {
      const message = 'Nie można ustalić początkowych terminów obu bloczków.';
      setEditStatus(message);
      showPlanEditError(message);
      return;
    }
    const originalDestinations = [
      { day: dayLabels[resolvePlanDayKey(movingEntry.day)] || movingEntry.day, startTime: formatTime(movingRange.start) },
      { day: dayLabels[resolvePlanDayKey(blocker.day)] || blocker.day, startTime: formatTime(blockerRange.start) },
    ];
    const destinations = [
      { day: targetDay, startTime: targetStartTime },
      ...(!randomizeBlocker ? [{
        day: dayLabels[resolvePlanDayKey(blockerDestination.dayKey)] || blockerDestination.dayKey,
        startTime: blockerDestination.startTime,
      }] : []),
    ];
    const planEntryIds = [Number(movingEntry.planEntryId), Number(blocker.planEntryId)];
    if (planEntryIds.some((id) => !Number.isSafeInteger(id) || id <= 0)
      || planEntryIds[0] === planEntryIds[1]) {
      const message = 'Nie można jednoznacznie wskazać obu bloczków do przeniesienia.';
      setEditStatus(message);
      showPlanEditError(message);
      return;
    }
    const displayEntryKeys = planEntryIds;
    setEditStatus('Zapisywanie obu terminów razem...');
    try {
      const result = await apiFetch(`/plan/${targetPlanId}/move-together`, {
        method: 'PUT',
        body: JSON.stringify({
          planEntryIds,
          destinations,
          ...(randomizeBlocker ? { randomizeBlocker: true } : {}),
        }),
      });
      applySwapResult(result, displayEntryKeys);
      const appliedDestinations = result.entries.map((entry) => ({
        day: entry.day,
        startTime: String(entry.time || '').split('-')[0].trim(),
      }));
      const randomizedPlacement = randomizeBlocker ? result.entries[1] : null;
      pushUndoAction(
        'jednoczesne przeniesienie zajęć',
        createBatchMoveAction(targetPlanId, planEntryIds, displayEntryKeys, appliedDestinations, originalDestinations)
      );
      setMoveSuggestions(null);
      refreshOtherPlanConflicts();
      setEditStatus(`${randomizeBlocker
        ? `Blokujący bloczek rozmieszczono losowo: ${randomizedPlacement.day}, ${randomizedPlacement.time}. `
        : 'Oba bloczki przeniesiono jednocześnie.'}${result.synchronized ? ' Zsynchronizowano też wspólne wykłady.' : ''}`);
    } catch (error) {
      const message = error.message || 'Nie udało się przenieść obu bloczków.';
      setEditStatus(message);
      showPlanEditError(message);
    }
  };

  const handleCrossPlanSwap = async () => {
    const sourcePlanId = manualPlanId || editingPlanId;
    const sourcePlanKey = manualPlanId ? manualPlanKey : selectedPlanKey;
    const targetPlan = crossPlanTargetPlan;
    const sourceEntry = crossPlanSourceEntry;
    const targetEntry = crossPlanTargetEntry;
    const sourcePlanEntryId = Number(sourceEntry?.planEntryId ?? crossPlanSourceEntryId);
    if (!sourcePlanId || !sourcePlanKey || !targetPlan || !Number.isSafeInteger(sourcePlanEntryId)
      || sourcePlanEntryId <= 0 || !targetEntry
      || String(sourcePlanId) === String(targetPlan.planId)) {
      setCrossPlanStatus('Wybierz po jednych zajęciach z dwóch różnych planów.');
      return;
    }
    if (!crossPlanTargetDay || !/^\d{2}:\d{2}$/.test(crossPlanTargetStartTime)) {
      setCrossPlanStatus('Wskaż dzień i godzinę rozpoczęcia zajęć z drugiego semestru.');
      return;
    }

    setCrossPlanSaving(true);
    setCrossPlanStatus('Zamienianie zajęć między planami...');
    setConflictResolutionMessage('');
    try {
      const targetPlanEntryId = Number(targetEntry.planEntryId);
      const result = await apiFetch(`/plan/${sourcePlanId}/swap-between-plans`, {
        method: 'PUT',
        body: JSON.stringify({
          otherPlanId: targetPlan.planId,
          sourcePlanKey,
          targetPlanKey: targetPlan.planKey,
          sourcePlanEntryId,
          targetPlanEntryId,
          sourceDay: getPlanEntryDayLabel(targetEntry),
          sourceStartTime: getPlanEntryStartTime(targetEntry),
          targetDay: crossPlanTargetDay,
          targetStartTime: crossPlanTargetStartTime,
        }),
      });
      applyCrossPlanSwapResult(result, sourcePlanId, targetPlan.planId);
      pushUndoAction(
        'zamiana zajęć między planami',
        createCrossPlanSwapAction(
          sourcePlanId,
          sourcePlanKey,
          targetPlan.planId,
          targetPlan.planKey,
          sourcePlanEntryId,
          targetPlanEntryId,
          {
            sourceDay: getPlanEntryDayLabel(sourceEntry),
            sourceStartTime: getPlanEntryStartTime(sourceEntry),
            targetDay: getPlanEntryDayLabel(targetEntry),
            targetStartTime: getPlanEntryStartTime(targetEntry),
          },
          {
            sourceDay: getPlanEntryDayLabel(targetEntry),
            sourceStartTime: getPlanEntryStartTime(targetEntry),
            targetDay: crossPlanTargetDay,
            targetStartTime: crossPlanTargetStartTime,
          }
        )
      );
      const message = `Zajęcia zamieniono miejscami.${result.synchronized ? ' Zsynchronizowano też wspólne wykłady.' : ''}`;
      setCrossPlanStatus(message);
      setEditStatus(message);
      setOtherPlanConflictCheck(null);
      setConflictResolutionSuggestions({});
      setActiveConflictResolution(null);
      refreshOtherPlanConflicts();
    } catch (error) {
      const message = error.message || 'Nie udało się zamienić zajęć między planami.';
      setCrossPlanStatus(message);
      setConflictResolutionMessage(message);
      setEditStatus(message);
    } finally {
      setCrossPlanSaving(false);
    }
  };

  const handleNavigateToConflictPlan = async () => {
    if (!crossPlanTargetPlan || typeof onNavigateToPlan !== 'function') return;
    setCrossPlanStatus('');
    try {
      await onNavigateToPlan(crossPlanTargetPlan);
    } catch (error) {
      setCrossPlanStatus(error.message || 'Nie udało się otworzyć planu z kolidującymi zajęciami.');
    }
  };

  const handleReorderEntries = async (entries, orderKey) => {
    if (!editingPlanId || !manualPlanId || !manualPlanKey || entries.some((entry) => entry.planEntryId == null)) {
      return;
    }

    const planEntryIds = entries.map((entry) => entry.planEntryId);
    // Zapamiętaj poprzednią kolejność z planOrderEdits (jeśli istnieje) lub z bieżącej listy.
    const previousOrder = entries.map((entry) => {
      const entryKey = entry.planEntryId ?? entry.courseId;
      const previous = planOrderEdits[entryKey];
      return previous?.manualOrder != null ? { id: entry.planEntryId, order: previous.manualOrder } : null;
    }).filter(Boolean);
    const previousOrderIds = previousOrder.length === entries.length
      ? previousOrder.sort((a, b) => a.order - b.order).map((item) => item.id)
      : null;

    const planId = editingPlanId;
    const planKey = manualPlanKey;

    setEditStatus('Zapisywanie kolejności bloczków...');
    try {
      await apiFetch(`/plan/${planId}/reorder`, {
        method: 'PUT',
        body: JSON.stringify({ planKey, orderKey, planEntryIds }),
      });
      setPlanOrderEdits((current) => {
        const updated = { ...current };
        entries.forEach((entry, index) => {
          const entryKey = entry.planEntryId ?? entry.courseId;
          updated[entryKey] = {
            manualOrderKey: orderKey,
            manualOrder: index,
          };
        });
        return updated;
      });

      // Akcja odwracająca: przywróć poprzednią kolejność (jeśli znana).
      if (previousOrderIds) {
        const reorderAction = (fromIds, toIds) => async () => {
          await apiFetch(`/plan/${planId}/reorder`, {
            method: 'PUT',
            body: JSON.stringify({ planKey, orderKey, planEntryIds: toIds }),
          });
          setPlanOrderEdits((current) => {
            const updated = { ...current };
            toIds.forEach((id, index) => {
              updated[id] = { manualOrderKey: orderKey, manualOrder: index };
            });
            return updated;
          });
          return reorderAction(toIds, fromIds);
        };
        pushUndoAction(
          'zmiana kolejności bloczków',
          reorderAction(planEntryIds, previousOrderIds)
        );
      } else {
        clearUndoHistory();
      }

      setEditStatus('Zapisano nową kolejność bloczków.');
    } catch (error) {
      const message = error.message || 'Nie udało się zmienić kolejności bloczków.';
      setEditStatus(message);
      showPlanEditError(message);
    }
  };

  const handleMoveFromEditor = async () => {
    if (!commentEditor) return;
    if (!dayLabels[commentEditor.targetDayKey] || !/^\d{2}:\d{2}$/.test(commentEditor.targetStartTime || '')) {
      const message = 'Nieprawidłowy nowy termin zajęć.';
      setEditStatus(message);
      showPlanEditError(message);
      return;
    }

    setMoveSaving(true);
    const moved = await handleMoveEntry(commentEditor, commentEditor.targetDayKey, commentEditor.targetStartTime);
    if (moved) {
      setCommentEditor((current) => ({
        ...current,
        day: dayLabels[current.targetDayKey],
        startTime: current.targetStartTime,
      }));
      setCommentStatus('Zapisano nowy termin zajęć.');
    } else {
      setCommentStatus('Nie udało się przenieść zajęć. Sprawdź wybrany termin.');
    }
    setMoveSaving(false);
  };

  const handleSaveComment = async (event) => {
    event.preventDefault();
    if (!commentEditor) return;

    setCommentSaving(true);
    setCommentStatus('');
    try {
      const itemKey = commentEditor.planEntryId ?? commentEditor.courseId;
      const originalComment = String(commentEditor.originalComment || '');
      const comment = String(commentEditor.comment || '').trim();
      const group = String(commentEditor.group || '').trim();
      const typeChanged = commentEditor.type !== commentEditor.originalType;
      const selectedLecturer = lecturerOptions.find((option) => String(option.value) === String(commentEditor.lecturerId));
      const lecturerChanged = String(commentEditor.lecturerId || '') !== String(commentEditor.originalLecturerId || '');
      const groupChanged = group !== String(commentEditor.originalGroup || '').trim();
      const commentChanged = comment !== originalComment;
      const roomChanged = String(commentEditor.roomId ?? '') !== String(commentEditor.originalRoomId ?? '');
      const selectedRoom = (manualRooms || []).find((option) => String(option.value) === String(commentEditor.roomId ?? ''));
      if (lecturerChanged && !selectedLecturer) throw new Error('Wybierz prowadzącego z listy.');
      if (roomChanged && String(commentEditor.roomId ?? '') !== '' && !selectedRoom) {
        throw new Error('Wybierz salę z listy.');
      }

      const changedFields = [];
      const changes = {};
      if (commentChanged) {
        changedFields.push('comment');
        changes.comment = comment;
      }
      if (typeChanged) {
        changedFields.push('type');
        changes.type = commentEditor.type;
      }
      if (lecturerChanged) {
        changedFields.push('lecturer');
        changes.lecturerId = commentEditor.lecturerId ? Number(commentEditor.lecturerId) : null;
      }
      if (groupChanged) {
        changedFields.push('group');
        changes.group = group;
      }
      if (roomChanged) {
        changedFields.push('room');
        changes.roomId = commentEditor.roomId ? Number(commentEditor.roomId) : null;
      }

      if (changedFields.length > 0) {
        await apiFetch(`/plan/${editingPlanId}/details`, {
          method: 'PUT',
          body: JSON.stringify({
            courseId: commentEditor.courseId,
            planEntryId: commentEditor.planEntryId,
            planKey: commentEditor.planKey,
            day: commentEditor.day,
            startTime: commentEditor.startTime,
            changes,
          }),
        });
      }

      if (commentChanged) {
        setPlanComments((current) => ({ ...current, [itemKey]: comment }));
      }
      setPlanEdits((current) => ({
        ...current,
        [itemKey]: {
          ...(current[itemKey] || {}),
          type: commentEditor.type,
          ...(lecturerChanged && selectedLecturer ? { lecturer: selectedLecturer.label, lecturerId: Number(selectedLecturer.value) } : {}),
          ...(groupChanged ? { group } : {}),
          ...(roomChanged ? { room: selectedRoom?.label ?? null, roomId: commentEditor.roomId ? Number(commentEditor.roomId) : null } : {}),
        },
      }));
      if (groupChanged) setSelectedGroup('all');
      if (changedFields.length > 0) {
        pushUndoAction(
          'edycja szczegółów zajęć',
          createEntryDetailsAction(
            editingPlanId,
            commentEditor,
            changedFields,
            {
              comment: originalComment,
              type: commentEditor.originalType,
              lecturer: commentEditor.lecturer,
              lecturerId: commentEditor.originalLecturerId ? Number(commentEditor.originalLecturerId) : null,
              group: commentEditor.originalGroup,
              room: commentEditor.originalRoom,
              roomId: commentEditor.originalRoomId ?? null,
            },
            {
              comment,
              type: commentEditor.type,
              lecturer: selectedLecturer?.label,
              lecturerId: selectedLecturer ? Number(selectedLecturer.value) : null,
              group,
              room: selectedRoom?.label ?? null,
              roomId: commentEditor.roomId ? Number(commentEditor.roomId) : null,
            }
          )
        );
      }
      if (lecturerChanged && String(commentEditor.originalLecturerId || '') === String(manualLecturerId || '')) {
        setManualLecturerSchedule([]);
        setManualLecturerAvailability({});
        setManualLecturerInsightError('');
        setManualLecturerInsightLoading(true);
      }
      setCommentEditor(null);
      setEditStatus('Zapisano zmiany zajęć.');

    } catch (error) {
      const errorMessage = error.message || 'Nie udało się zapisać zmian zajęć.';
      setCommentStatus(errorMessage);
      showPlanEditError(errorMessage);
    } finally {
      setCommentSaving(false);
    }
  };

  const normalizedPlan = useMemo(() => {
    if (!plan || typeof plan !== 'object') return {};

    if (plan.results && typeof plan.results === 'object' && !Array.isArray(plan.results)) {
      return plan.results;
    }

    if (plan.plan && typeof plan.plan === 'object' && !Array.isArray(plan.plan)) {
      return plan.plan;
    }

    if (plan.plans && typeof plan.plans === 'object' && !Array.isArray(plan.plans)) {
      return plan.plans;
    }

    if (Array.isArray(plan)) return { plan: { plan } };

    if (typeof plan === 'object' && !Array.isArray(plan)) {
      const directPlanObject = Object.entries(plan).find(([, value]) => value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value?.plan));
      if (directPlanObject) {
        return plan;
      }

      if (plan.plan && Array.isArray(plan.plan)) {
        return { plan: { plan: plan.plan, stats: plan.stats || null } };
      }

      return plan;
    }

    return {};
  }, [plan]);

  const allPlanKeys = useMemo(() => Object.keys(normalizedPlan), [normalizedPlan]);


  const semesterOptions = useMemo(() => {
    const availableSemesters = new Set();
    const semesterSpecializationOptions = new Set();

    allPlanKeys.forEach((key) => {
      if (key === 'Przedmioty wielosemestralne') return;
      const { semester: semStr, specialization: planSpecRaw } = parsePlanVariantKey(key);
      if (!semStr) return;

      const semNumbers = getPlannerSemesters(semStr);
      const specValue = planSpecRaw;

      semNumbers.forEach((num) => {
        availableSemesters.add(num);
        if (specValue) semesterSpecializationOptions.add(`${num}|${specValue}`);
      });
    });

    savedPlans.forEach((entry) => {
      getPlannerSemesters(parsePlanVariantKey(entry.planKey).semester).forEach((semester) => {
        availableSemesters.add(semester);
      });
    });

    // W widoku wygenerowanego planu pokazujemy tylko semestry, dla których
    // istnieje wariant planu. Dzięki temu nie można wybrać semestru, który
    // nigdy nie został wygenerowany. W trybie planu ręcznego pozostawiamy
    // wszystkie semestry, ponieważ plan można utworzyć na żądanie.
    if (manualPlanId) {
      ['1', '2', '3', '4', '5', '6', '7', '8'].forEach((semester) => {
        availableSemesters.add(semester);
      });
    }

    const baseSemesters = [...availableSemesters].sort((a, b) => Number(a) - Number(b));

    const specializationSemesters = [...semesterSpecializationOptions]
      .sort((a, b) => {
        const [semesterA, specA = ''] = a.split('|');
        const [semesterB, specB = ''] = b.split('|');
        return Number(semesterA) - Number(semesterB) || specA.localeCompare(specB, 'pl');
      });

    const allSpecializations = [
      'Ogólne',
      'CTS',
      'IOSI',
      'ISP',
      'CTS+ISP',
      'CTS+IOSI',
      'CTS+IOSI+ISP',
    ];
    ['5', '6'].forEach((semester) => {
      allSpecializations.forEach((specialization) => {
        const option = `${semester}|${specialization}`;
        if (!specializationSemesters.includes(option)) specializationSemesters.push(option);
      });
    });

    specializationSemesters.sort((a, b) => {
      const [semesterA, specA = ''] = a.split('|');
      const [semesterB, specB = ''] = b.split('|');
      return Number(semesterA) - Number(semesterB) || specA.localeCompare(specB, 'pl');
    });

    return [...baseSemesters, ...specializationSemesters];
  }, [allPlanKeys, savedPlans, manualPlanId]);

  const semesterSelectOptions = useMemo(() => semesterOptions.filter((option) => option !== 'all'), [semesterOptions]);

  // Reset filtrów przy zmianie kontekstu planu/semestru/trybu robimy warunkowo
  // w trakcie renderu (wzorzec "adjusting state when props change"), zamiast
  // wywoływać setState synchronicznie w efekcie.
  const [filterContextKey, setFilterContextKey] = useState(null);
  const nextFilterContextKey = `${initialSemester ?? ''}|${studyMode ?? ''}|${semesterOptions.join('\u0000')}`;
  if (filterContextKey !== nextFilterContextKey) {
    setFilterContextKey(nextFilterContextKey);
    const fallbackSemester = semesterOptions.length > 0 ? semesterOptions[0] : '1';
    const preferredSemester = initialSemester ? String(initialSemester) : readStoredValue('planist:lastSemesterFilter', null) || fallbackSemester;
    const validSemester = semesterOptions.includes(preferredSemester)
      ? preferredSemester
      : fallbackSemester;

    setSelectedSemesterFilter((current) => {
      if (initialSemester && semesterOptions.includes(String(initialSemester))) {
        return String(initialSemester);
      }
      if (current && current !== 'all' && semesterOptions.includes(current)) {
        return current;
      }
      return validSemester;
    });

    setSelectedStudyModeFilter((current) => {
      const preferredMode = normalizeStudyMode(studyMode);
      if (studyModeOptions.includes(preferredMode)) {
        return preferredMode;
      }
      const restoredMode = readStoredValue('planist:lastStudyModeLabel', null);
      if (current === 'all') {
        return restoredMode && ['STAC', 'NSTAC'].includes(restoredMode) ? restoredMode : normalizeStudyMode(studyMode);
      }
      if (studyModeOptions.includes(current)) {
        return current;
      }
      return restoredMode && ['STAC', 'NSTAC'].includes(restoredMode) ? restoredMode : normalizeStudyMode(studyMode);
    });
    setSelectedSpecializationFilter('all');
    setSelectedPlanKey('__all__');
    setSelectedGroup('all');
  }

  const savedSemesterOptions = useMemo(() => {
    const availableSemesters = new Set();
    allPlanKeys.forEach((key) => {
      if (key === 'Przedmioty wielosemestralne') return;
      getPlannerSemesters(parsePlanVariantKey(key).semester).forEach((semester) => availableSemesters.add(semester));
    });
    savedPlans.forEach((entry) => {
      getPlannerSemesters(parsePlanVariantKey(entry.planKey).semester).forEach((semester) => availableSemesters.add(semester));
    });
    return [...availableSemesters].sort((left, right) => Number(left) - Number(right));
  }, [allPlanKeys, savedPlans]);
  // Lista semestrów widoczna w selektorze. W trybie planu ręcznego pokazujemy
  // wszystkie semestry (plan można utworzyć na żądanie), a w widoku
  // wygenerowanego planu wyłącznie te, które faktycznie istnieją.
  const numericSemesterOptions = semesterSelectOptions.filter((option) => /^\d+$/.test(option));
  const visibleSemesterOptions = manualPlanId ? numericSemesterOptions : savedSemesterOptions;

  const semesterFilterValue = useMemo(() => {
    return resolveSemesterFilterValue(selectedSemesterFilter, semesterOptions);
  }, [selectedSemesterFilter, semesterOptions]);

  if (visibleSemesterOptions.length > 0 && (!selectedSemesterFilter || selectedSemesterFilter === 'all')) {
    setSelectedSemesterFilter(visibleSemesterOptions[0]);
  }
  if (!studyModeOptions.includes(selectedStudyModeFilter)) {
    setSelectedStudyModeFilter(studyModeOptions[0]);
  }

  const filteredPlanKeysBySemAndMode = useMemo(() => {
    return allPlanKeys.filter(key => {
      if (key === 'Przedmioty wielosemestralne') {
        return semesterFilterValue === 'all';
      }
      const { semester: semStr, specialization: planSpecRaw, studyMode: mode } = parsePlanVariantKey(key);
      const planSemNumbers = getPlannerSemesters(semStr);
      const selectedSemester = semesterFilterValue?.includes('|') ? semesterFilterValue.split('|')[0] : semesterFilterValue;
      const selectedSpecialization = semesterFilterValue?.includes('|') ? semesterFilterValue.split('|')[1] : null;
      const semMatch = semesterFilterValue === 'all' || (planSemNumbers.length > 0 && planSemNumbers.includes(selectedSemester));
      const specializationMatch = (() => {
        if (!selectedSpecialization || selectedSpecialization === 'all') {
          return true;
        }

        const planSpec = String(planSpecRaw || '').trim();
        // General data is merged into specialization variants during generation.
        // Therefore "Ogólne" must keep all variants for that semester visible.
        if (selectedSpecialization === 'Ogólne') {
          return true;
        }
        if (!planSpec) {
          return selectedSpecialization === 'Ogólne';
        }

        return planVariantMatchesSelectedSpecialization(planSpec, selectedSpecialization);
      })();
      const modeMatch = selectedStudyModeFilter === 'all' ? true : (mode || 'STAC') === selectedStudyModeFilter;
      return semMatch && specializationMatch && modeMatch;
    });
  }, [allPlanKeys, semesterFilterValue, selectedStudyModeFilter]);

  if (visibleSemesterOptions.length > 0 && semesterFilterValue !== selectedSemesterFilter) {
    setSelectedSemesterFilter(semesterFilterValue);
  }

  const specializationOptions = useMemo(() => {
    const selectedSemesterValue = selectedSemesterFilter?.includes('|') ? selectedSemesterFilter.split('|')[0] : selectedSemesterFilter;
    if (selectedSemesterValue === '1') {
      return ['INF', 'IDSI'];
    }
    if (manualPlanId && ['5', '6', '8'].includes(selectedSemesterValue)) {
      return ['Ogólne', 'CTS', 'IOSI', 'ISP', 'CTS+ISP', 'CTS+IOSI', 'CTS+IOSI+ISP'];
    }

    const isSpecRelevant = filteredPlanKeysBySemAndMode.some(key => {
      const [semStr] = key.split('|');
      return ['5', '6', '8'].includes(semStr);
    });

    if (!isSpecRelevant) {
      return []; // Don't show the filter if no relevant semesters are in view
    }

    const semesterIsFiveOrSix = selectedSemesterValue === '5' || selectedSemesterValue === '6';
    const allPossibleSpecs = [
      'CTS',
      'IOSI',
      'ISP',
      'CTS+ISP',
      'CTS+IOSI',
      'CTS+IOSI+ISP',
    ];

    const visibleSpecs = semesterIsFiveOrSix
      ? allPossibleSpecs
      : [...allPossibleSpecs, 'Ogólne'];

    return ['all', ...(semesterIsFiveOrSix ? ['Ogólne'] : []), ...visibleSpecs];
  }, [filteredPlanKeysBySemAndMode, selectedSemesterFilter, manualPlanId]);

  const filterPlanItemsBySpecialization = (items = [], selectedFilter) => {
    if (selectedFilter === 'all' || selectedFilter === 'Wszystkie') {
      return items;
    }

    return items.filter((item) => {
      const itemSpecValue = item.specjalnosc || item.specialization || '';
      return courseMatchesSelectedSpecialization(itemSpecValue, selectedFilter);
    });
  };

  const planKeys = useMemo(() => {
    let resolvedPlanKeys;

    const selectedSemesterValue = semesterFilterValue?.includes('|') ? semesterFilterValue.split('|')[0] : semesterFilterValue;
    const selectedSemesterSpec = semesterFilterValue?.includes('|') ? semesterFilterValue.split('|')[1] : null;

    if (selectedSpecializationFilter === 'all' || selectedSpecializationFilter === 'Wszystkie') {
      if ((selectedSemesterValue === '5' || selectedSemesterValue === '6') && selectedSemesterSpec) {
        resolvedPlanKeys = filteredPlanKeysBySemAndMode.filter((key) => {
          if (key === 'Przedmioty wielosemestralne') {
            return false;
          }
          const { specialization: planSpecRaw } = parsePlanVariantKey(key);
          const planSpec = String(planSpecRaw || '').trim();
          return planVariantMatchesSelectedSpecialization(planSpec, selectedSemesterSpec);
        });
      } else {
        resolvedPlanKeys = filteredPlanKeysBySemAndMode;
      }
    } else {
      resolvedPlanKeys = filteredPlanKeysBySemAndMode.filter((key) => {
        if (key === 'Przedmioty wielosemestralne') {
          return false;
        }

        const { semester: variantSemester, specialization: planSpecRaw } = parsePlanVariantKey(key);
        if (selectedSemesterValue === '1' || variantSemester === '1') {
          return selectedSemesterValue === '1'
            && planVariantMatchesSelectedDirection(planSpecRaw, selectedSpecializationFilter);
        }

        const variant = normalizedPlan[key];
        const planItems = Array.isArray(variant?.plan) ? variant.plan : [];

        if (planItems.length === 0) {
          const { semester: semStr } = parsePlanVariantKey(key);
          const planSpec = String(planSpecRaw || '').trim();
          const isRelevantSemForSpec = ['5', '6', '8'].includes(semStr);

          if (selectedSpecializationFilter === 'Ogólne') {
            return isGeneralSpecialization(planSpec);
          }

          if (isRelevantSemForSpec && isGeneralSpecialization(planSpec)) {
            return true;
          }

          return planVariantMatchesSelectedSpecialization(planSpec, selectedSpecializationFilter);
        }

        return filterPlanItemsBySpecialization(planItems, selectedSpecializationFilter).length > 0;
      });
    }

    if (semesterFilterValue === 'all' && resolvedPlanKeys.length === 0 && filteredPlanKeysBySemAndMode.length > 0) {
      const fallbackKeys = filteredPlanKeysBySemAndMode.filter((key) => key !== 'Przedmioty wielosemestralne');
      // Zwracamy kopię, aby wynik nie współdzielił referencji z inną memoizowaną listą.
      return fallbackKeys.length > 0 ? [...fallbackKeys] : [...filteredPlanKeysBySemAndMode];
    }

    return [...resolvedPlanKeys];
  }, [filteredPlanKeysBySemAndMode, normalizedPlan, selectedSpecializationFilter, semesterFilterValue]);

  const keepInfAndIdsiSeparate = hasInfAndIdsiVariantPair(planKeys);

  // Kontekst planu służy do unieważniania danych rozwiązywania konfliktów,
  // zamiast czyszczenia ich efektem przy każdej zmianie planu.
  const otherPlanConflictIdentity = `${manualPlanId || editingPlanId || ''}|${manualPlanId ? manualPlanKey : selectedPlanKey}|${selectedPlanKey === '__all__' ? planKeys.join(',') : ''}`;
  const activeConflictResolution = activeConflictResolutionState?.conflictIdentity === otherPlanConflictIdentity
    ? activeConflictResolutionState
    : null;

  const autoPlanKey = !planKeys.length
    ? ''
    : (!selectedPlanKey || !planKeys.includes(selectedPlanKey))
      // Keep related variants combined by default, but never combine INF and IDSI.
      ? (planKeys.length > 1 && !keepInfAndIdsiSeparate ? '__all__' : planKeys[0])
      : null;
  if (autoPlanKey !== null && autoPlanKey !== selectedPlanKey) {
    setSelectedPlanKey(autoPlanKey);
  }

  const planSelectionOptions = (() => {
    const options = [];
    if (planKeys.length > 1 && !keepInfAndIdsiSeparate) {
      options.push({ value: '__all__', label: 'Wszystkie pasujące warianty' });
    }
    planKeys.forEach((key) => {
      options.push({ value: key, label: getPlanVariantLabel(key) });
    });
    return options;
  })();

  const loadedPlanMetadataId = plan?.metadata?.id_plan;
  const reviewVariants = (() => {
    if (manualPlanId) {
      return manualPlanKey
        ? [{ planId: manualPlanId, planKey: manualPlanKey, label: getPlanVariantLabel(manualPlanKey) }]
        : [];
    }
    const loadedPlanId = loadedPlanMetadataId || (isEditing ? editingPlanId : null);
    return allPlanKeys
      .filter((key) => key && key !== 'Przedmioty wielosemestralne')
      .map((key) => {
        if (loadedPlanId) {
          return { planId: loadedPlanId, planKey: key, label: getPlanVariantLabel(key) };
        }
        const matchingPlan = savedPlans
          .filter((entry) => entry?.planId && entry.planKey === key)
          .sort((left, right) => (
            new Date(right.date || 0) - new Date(left.date || 0)
            || Number(right.planId) - Number(left.planId)
          ))[0];
        if (matchingPlan) {
          return { planId: matchingPlan.planId, planKey: key, label: getPlanVariantLabel(key) };
        }
        if (editingPlanId && selectedPlanKey === key) {
          return { planId: editingPlanId, planKey: key, label: getPlanVariantLabel(key) };
        }
        return null;
      })
      .filter(Boolean);
  })();

  // Combined plan data logic
  const combinedPlanData = useMemo(() => {
    if (planKeys.length === 0) {
      return {
        plan: [],
        unscheduled: [],
        stats: null,
        columnWidths: {},
        activeDays: [],
        studyMode: selectedStudyModeFilter === 'all' ? studyMode : selectedStudyModeFilter,
      };
    }

    if (planKeys.length === 1) {
      const key = planKeys[0];
      const variant = normalizedPlan[key];
      if (!variant) return { plan: [], unscheduled: [], stats: null, columnWidths: {}, activeDays: [], studyMode: selectedStudyModeFilter === 'all' ? studyMode : selectedStudyModeFilter };
      const { studyMode: mode } = parsePlanVariantKey(key);
      return {
        plan: filterPlanItemsBySpecialization(variant.plan || [], selectedSpecializationFilter),
        unscheduled: variant.unscheduled || [],
        stats: variant.stats || null,
        columnWidths: variant.columnWidths || {},
        activeDays: variant.activeDays || [],
        studyMode: normalizeStudyMode(mode || studyMode),
      };
    }

    // Combine multiple selected plan keys
    let combinedPlan = [];
    let combinedUnscheduled = [];
    const aggregatedStats = {
      hard: { ok: 0, total: 0 },
      hardCourses: { ok: 0, total: 0 },
      hardStudentAssignments: { ok: 0, total: 0 },
      soft: { ok: 0, total: 0 },
      prefs: { ok: 0, total: 0 },
      studentConflicts: { count: 0, totalStudents: 0 },
      generationTimeMs: 0,
      optimization: null,
    };
    let hasHardCoursesStats = true;
    const combinedColumnWidths = {};
    const combinedActiveDays = new Set();

    const seenPlanItems = new Map(); // For deduplicating plan items
    const seenUnscheduledItems = new Set(); // For deduplicating unscheduled items

    planKeys.forEach(key => {
      const variant = normalizedPlan[key];
      if (!variant) return;

      // Combine plan items
      filterPlanItemsBySpecialization(variant.plan || [], selectedSpecializationFilter).forEach(item => {
        const itemKey = JSON.stringify({
          day: item.day,
          time: item.time,
          name: item.name,
          lecturer: item.lecturer,
          room: item.room,
          type: item.type,
          specialization: item.specjalnosc || item.specialization || '',
          group: item.group,
          data_rozpoczecia: item.data_rozpoczecia,
          data_zakonczenia: item.data_zakonczenia,
        });
        if (!seenPlanItems.has(itemKey)) {
          seenPlanItems.set(itemKey, item);
          combinedPlan.push(item);
        }
      });

      // Combine unscheduled items
      (variant.unscheduled || []).forEach(item => {
        if (!seenUnscheduledItems.has(item.id)) {
          seenUnscheduledItems.add(item.id);
          combinedUnscheduled.push(item);
        }
      });

      // Aggregate stats
      if (variant.stats) {
        aggregatedStats.hard.ok += variant.stats.hard?.ok || 0;
        aggregatedStats.hard.total += variant.stats.hard?.total || 0;
        if (variant.stats.hardCourses) {
          aggregatedStats.hardCourses.ok += variant.stats.hardCourses.ok || 0;
          aggregatedStats.hardCourses.total += variant.stats.hardCourses.total || 0;
        } else {
          hasHardCoursesStats = false;
        }
        aggregatedStats.hardStudentAssignments.ok += variant.stats.hardStudentAssignments?.ok || 0;
        aggregatedStats.hardStudentAssignments.total += variant.stats.hardStudentAssignments?.total || 0;
        aggregatedStats.soft.ok += variant.stats.soft?.ok || 0;
        aggregatedStats.soft.total += variant.stats.soft?.total || 0;
        aggregatedStats.prefs.ok += variant.stats.prefs?.ok || 0;
        aggregatedStats.prefs.total += variant.stats.prefs?.total || 0;
        aggregatedStats.studentConflicts.count += variant.stats.studentConflicts?.count || 0;
        aggregatedStats.studentConflicts.totalStudents += variant.stats.studentConflicts?.totalStudents || 0;
        if (variant.stats.generationTimeMs && !aggregatedStats.generationTimeMs) {
          aggregatedStats.generationTimeMs = variant.stats.generationTimeMs;
        }
        if (!aggregatedStats.optimization && variant.stats.optimization) {
          aggregatedStats.optimization = variant.stats.optimization;
        }
      }

      // Combine column widths
      for (const day in variant.columnWidths) {
        if (variant.columnWidths[day] === 'wide') {
          combinedColumnWidths[day] = 'wide';
        }
      }

      // Combine active days
      (variant.activeDays || []).forEach(day => combinedActiveDays.add(day));
    });

    // Recalculate percentages for aggregated stats
    const finalAggregatedStats = {
      ...aggregatedStats,
      optimization: aggregateObjectiveReports(planKeys.map((key) => (
        normalizedPlan[key]?.stats?.combinedOptimization
          || normalizedPlan[key]?.stats?.optimization
      ))) || aggregatedStats.optimization,
      hasHardCoursesStats,
      hardOkPct: aggregatedStats.hard.total > 0 ? Math.round((aggregatedStats.hard.ok / aggregatedStats.hard.total) * 100) : 100,
      softOkPct: aggregatedStats.soft.total > 0 ? Math.round((aggregatedStats.soft.ok / aggregatedStats.soft.total) * 100) : 100,
      preferredOkPct: aggregatedStats.prefs.total > 0 ? Math.round((aggregatedStats.prefs.ok / aggregatedStats.prefs.total) * 100) : 100,
    };

    return {
      plan: combinedPlan,
      unscheduled: combinedUnscheduled,
      stats: finalAggregatedStats,
      columnWidths: combinedColumnWidths,
      activeDays: Array.from(combinedActiveDays).sort((a, b) => polishWeekdaysOrder.indexOf(a) - polishWeekdaysOrder.indexOf(b)),
      studyMode: selectedStudyModeFilter === 'all' ? studyMode : selectedStudyModeFilter,
    };
  }, [planKeys, normalizedPlan, selectedSpecializationFilter, selectedStudyModeFilter, studyMode]);

  const semesterForHeader = (() => {
    if (semesterFilterValue !== 'all') return semesterFilterValue;
    if (planKeys.length > 0) {
      return planKeys[0];
    }
    return '1';
  })();

  const headerSpecializationAbbrev = getHeaderSpecializationAbbrev({
    selectedPlanKey,
    selectedSpecializationFilter,
    semesterFilterValue,
    firstPlanKey: planKeys[0] || '',
  });

  const openManualPlanVariant = async (semester, specialization) => {
    const [, , currentMode = studyMode] = manualPlanKey.split('|');
    setManualPlanSwitching(true);
    setManualEntryStatus('');
    try {
      const result = await apiFetch('/plan/manual', {
        method: 'POST',
        body: JSON.stringify({
          semester,
          studyMode: currentMode,
          specialization: specialization === 'Ogólne' ? '' : specialization,
          createdBy: user?.login || null,
        }),
      });
      clearUndoHistory();
      setSelectedSemesterFilter(semester);
      setSelectedStudyModeFilter(currentMode);
      setSelectedSpecializationFilter('all');
      setSelectedPlanKey(result.planKey);
      onManualPlanChange?.({ result, semester, studyMode: currentMode });
      setPlanCopies([]);
      setPlanEdits({});
      setPlanComments({});
      setSelectedGroup('all');
      if (typeof window !== 'undefined') {
        window.sessionStorage.setItem('planist:lastSemesterFilter', semester);
      }
    } catch (error) {
      setManualEntryStatus(error.message || 'Nie udało się otworzyć planu dla wybranego semestru.');
    } finally {
      setManualPlanSwitching(false);
    }
  };

  const handleSemesterSelection = async (semester) => {
    if (!semester) return;
    const targetSemester = String(semester).split('|')[0];
    if (manualPlanId) {
      const [, selectedSpecialization = ''] = String(semester).split('|');
      setPlanSwitchStatus('');
      if (onPlanSemesterChange) {
        setManualPlanSwitching(true);
        try {
          const switchedMode = await onPlanSemesterChange(targetSemester, selectedStudyModeFilter);
          if (switchedMode) {
            setSelectedSemesterFilter(targetSemester);
            setSelectedStudyModeFilter(switchedMode);
            setSelectedSpecializationFilter('all');
            setSelectedPlanKey('__all__');
            setSelectedGroup('all');
            setIsEditing(false);
            setEditingPlanId(null);
            setClipboardEntry(null);
            setPlanCopies([]);
            setPlanEdits({});
            setPlanComments({});
            if (typeof window !== 'undefined') {
              window.sessionStorage.setItem('planist:lastSemesterFilter', targetSemester);
              window.sessionStorage.setItem('planist:lastStudyModeLabel', switchedMode);
            }
            return;
          }
        } catch (error) {
          setPlanSwitchStatus(error.message || 'Nie udało się wczytać planu dla wybranego semestru.');
          return;
        } finally {
          setManualPlanSwitching(false);
        }
      }
      const [, currentSpecialization = 'Ogólne'] = manualPlanKey.split('|');
      const requestedSpecialization = normalizeSpecializationValue(selectedSpecialization);
      const semesterSpecialization = targetSemester === '1'
        ? (['INF', 'IDSI'].includes(requestedSpecialization)
          ? requestedSpecialization
          : ['INF', 'IDSI'].includes(currentSpecialization) ? currentSpecialization : 'INF')
        : ['5', '6', '8'].includes(targetSemester)
          ? (['CTS', 'IOSI', 'ISP', 'CTS+ISP', 'CTS+IOSI', 'CTS+IOSI+ISP'].includes(requestedSpecialization)
            ? requestedSpecialization
            : ['CTS', 'IOSI', 'ISP', 'CTS+ISP', 'CTS+IOSI', 'CTS+IOSI+ISP'].includes(currentSpecialization)
              ? currentSpecialization
            : 'Ogólne')
          : 'Ogólne';
      await openManualPlanVariant(targetSemester, semesterSpecialization);
      return;
    }
    const nextStudyMode = resolveStudyModeForSemester(
      allPlanKeys,
      targetSemester,
      selectedStudyModeFilter
    );
    const nextModePlan = savedPlans.find((entry) => {
      const variant = parsePlanVariantKey(entry.planKey);
      return getPlannerSemesters(variant.semester).includes(targetSemester)
        && normalizeStudyMode(variant.studyMode) === normalizeStudyMode(nextStudyMode);
    });
    const hasCurrentSemesterPlan = allPlanKeys.some((key) => {
      const variant = parsePlanVariantKey(key);
      return getPlannerSemesters(variant.semester).includes(targetSemester)
        && variant.studyMode === nextStudyMode;
    });
    setPlanSwitchStatus('');
    if ((!hasCurrentSemesterPlan || nextModePlan) && onPlanSemesterChange) {
      setManualPlanSwitching(true);
      try {
        const switchedMode = await onPlanSemesterChange(targetSemester, nextStudyMode);
        if (switchedMode) {
          setSelectedSemesterFilter(targetSemester);
          setSelectedStudyModeFilter(switchedMode);
          setSelectedSpecializationFilter('all');
          setSelectedPlanKey('__all__');
          setSelectedGroup('all');
          setIsEditing(false);
          setEditingPlanId(null);
          setClipboardEntry(null);
          setPlanCopies([]);
          setPlanEdits({});
          setPlanComments({});
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem('planist:lastSemesterFilter', targetSemester);
            window.sessionStorage.setItem('planist:lastStudyModeLabel', switchedMode);
          }
          return;
        }
        setPlanSwitchStatus(`Brak zapisanego wygenerowanego planu dla semestru ${targetSemester}.`);
      } catch (error) {
        setPlanSwitchStatus(error.message || 'Nie udało się wczytać wygenerowanego planu.');
        return;
      } finally {
        setManualPlanSwitching(false);
      }
    }
    setSelectedStudyModeFilter(nextStudyMode);
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('planist:lastStudyModeLabel', nextStudyMode);
    }
    setSelectedSemesterFilter(semester);
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem('planist:lastSemesterFilter', semester);
    }
    setSelectedSpecializationFilter('all');
    setSelectedPlanKey('__all__');
    setSelectedGroup('all');
  };

  const selectedPlanData = useMemo(() => {
    if (!selectedPlanKey || selectedPlanKey === '__all__') {
      return combinedPlanData;
    }

    const variant = normalizedPlan[selectedPlanKey];
    if (!variant) {
      return {
        plan: [],
        unscheduled: [],
        stats: null,
        columnWidths: {},
        activeDays: [],
        studyMode: selectedStudyModeFilter === 'all' ? studyMode : selectedStudyModeFilter,
      };
    }

    const { studyMode: mode } = parsePlanVariantKey(selectedPlanKey);
    return {
      plan: filterPlanItemsBySpecialization(variant.plan || [], selectedSpecializationFilter),
      unscheduled: variant.unscheduled || [],
      stats: variant.stats || null,
      columnWidths: variant.columnWidths || {},
      activeDays: variant.activeDays || [],
      studyMode: normalizeStudyMode(mode || (selectedStudyModeFilter === 'all' ? studyMode : selectedStudyModeFilter)),
    };
  }, [combinedPlanData, normalizedPlan, selectedPlanKey, selectedSpecializationFilter, selectedStudyModeFilter, studyMode]);

  const effectivePlan = selectedPlanData.plan;
  const unscheduledForSelectedKey = filterPlanItemsBySpecialization(
    selectedPlanData.unscheduled,
    selectedSpecializationFilter
  ).filter((item) => (
      !manuallyAddedCourseIds.some((savedKey) => {
        const [savedPlanId, id] = savedKey.split('|');
        return String(savedPlanId) === String(manualPlanId || editingPlanId)
          && [item.sourceId, item.courseId, item.id, item.zajecia_id].some((itemId) => (
          itemId != null
          && (String(itemId) === String(id) || String(itemId).startsWith(`${id}-`))
          ));
      })
    ));
  const scheduledCourseIds = new Set(effectivePlan
    .map((item) => item.sourceId ?? item.courseId ?? item.id)
    .filter((id) => id != null)
    .map(String));
  const unscheduledCourseIds = new Set(unscheduledForSelectedKey
    .map((item) => item.sourceId ?? item.courseId ?? item.id ?? item.zajecia_id)
    .filter((id) => id != null)
    .map(String)
    .filter((id) => !scheduledCourseIds.has(id)));
  const derivedCourseCount = new Set([...scheduledCourseIds, ...unscheduledCourseIds]).size;
  const totalCourseCount = derivedCourseCount;
  const scheduledCourseCount = scheduledCourseIds.size;
  const unscheduledCourseCount = Math.max(0, totalCourseCount - scheduledCourseCount);
  // Statystyki pokazujemy tylko wtedy, gdy dla bieżącego filtra semestru
  // istnieje wariant planu. Inaczej po przełączeniu na semestr bez planu
  // wyświetlały się dane starego planu (i brakowało w nich np. pola `hard`).
  const hasPlanForCurrentSelection = planKeys.length > 0;
  const baseEffectiveStats = hasPlanForCurrentSelection && (selectedPlanData.stats || stats)
    ? {
      ...(stats || {}),
      ...(selectedPlanData.stats || {}),
      optimization: [
        'joint-selection-plan-evaluation-including-unscheduled-penalty',
        'selected-variant-objective-aggregation-including-unscheduled-penalty',
      ].includes(stats?.optimization?.objectiveValueSource)
        ? stats.optimization
        : selectedPlanData.stats?.combinedOptimization
        ?? selectedPlanData.stats?.optimization
        ?? stats?.optimization,
    }
    : null;
  const normalizedHardStats = {
    ok: 0,
    total: 0,
    ...(baseEffectiveStats?.hard || {}),
  };
  const normalizedSoftStats = {
    ok: 0,
    total: 0,
    ...(baseEffectiveStats?.soft || {}),
  };
  const normalizedPrefStats = {
    ok: 0,
    total: 0,
    ...(baseEffectiveStats?.prefs || {}),
  };
  const effectiveStats = baseEffectiveStats
    ? {
      ...baseEffectiveStats,
      hard: normalizedHardStats,
      soft: normalizedSoftStats,
      prefs: normalizedPrefStats,
      hardOkPct: Number.isFinite(baseEffectiveStats.hardOkPct)
        ? baseEffectiveStats.hardOkPct
        : (normalizedHardStats.total > 0
          ? Math.round((normalizedHardStats.ok / normalizedHardStats.total) * 100)
          : 100),
      softOkPct: Number.isFinite(baseEffectiveStats.softOkPct)
        ? baseEffectiveStats.softOkPct
        : (normalizedSoftStats.total > 0
          ? Math.round((normalizedSoftStats.ok / normalizedSoftStats.total) * 100)
          : 100),
      preferredOkPct: Number.isFinite(baseEffectiveStats.preferredOkPct)
        ? baseEffectiveStats.preferredOkPct
        : (normalizedPrefStats.total > 0
          ? Math.round((normalizedPrefStats.ok / normalizedPrefStats.total) * 100)
          : 100),
      optimization: [
        'joint-selection-plan-evaluation-including-unscheduled-penalty',
        'selected-variant-objective-aggregation-including-unscheduled-penalty',
      ].includes(baseEffectiveStats.optimization?.objectiveValueSource)
        ? baseEffectiveStats.optimization
        : reconcileOptimizationReport(
          baseEffectiveStats.optimization,
          unscheduledCourseCount
        ),
    }
    : null;
  const objectiveSummary = getObjectiveSummary(effectiveStats?.optimization);
  const currentStudyMode = selectedPlanData.studyMode;
  const columnWidthsForGrid = selectedPlanData.columnWidths;
  const activeDaysForGrid = selectedPlanData.activeDays;
  const moveDayOptions = (currentStudyMode === 'STAC' || currentStudyMode === 'ST') ? fullTimeDaysOrder : partTimeDaysOrder;
  const availabilityScope = {
    planKey: selectedPlanKey === '__all__' ? '' : selectedPlanKey,
    semester: selectedSemesterFilter === 'all' ? '' : selectedSemesterFilter,
    studyMode: currentStudyMode,
    specialization: selectedSpecializationFilter === 'all' ? '' : selectedSpecializationFilter,
  };
  const dayOverridePlanKey = manualPlanId
    ? manualPlanKey
    : selectedPlanKey && selectedPlanKey !== '__all__'
      ? selectedPlanKey
      : planKeys[0] || '';
  const dayOverridePlanId = manualPlanId
    || savedPlans.find((savedPlan) => savedPlan.planKey === dayOverridePlanKey)?.planId
    || null;
  const currentDayOverrides = dayOverridePlanId && dayOverridePlanKey ? dayOverrides : [];
  const dayOverrideCopies = useMemo(() => (
    (dayOverridePlanId && dayOverridePlanKey ? dayOverrides : [])
      .flatMap((override) => copyScheduleEntriesForOverride([...effectivePlan], override))
  ), [dayOverrides, dayOverridePlanId, dayOverridePlanKey, effectivePlan]);
  const planWithCopies = [
    ...effectivePlan,
    ...planCopies
      .filter((copy) => String(copy.planId) === String(editingPlanId)
        && (selectedPlanKey === '__all__' || !copy.planKey || copy.planKey === selectedPlanKey))
      .map((copy) => copy.entry),
  ];
  const crossPlanCurrentPlanId = manualPlanId || editingPlanId;
  const crossPlanCurrentPlanKey = manualPlanId ? manualPlanKey : selectedPlanKey;
  const activeConflictPlanOptions = crossPlanOptions.filter((option) => (
    activeConflictResolution
      && String(option.planId) === String(activeConflictResolution.planId)
      && String(option.planId) !== String(crossPlanCurrentPlanId)
  ));
  const conflictSemesters = Array.isArray(activeConflictResolution?.semesters)
    ? activeConflictResolution.semesters.map(String)
    : activeConflictResolution?.semesters == null
      ? []
      : [String(activeConflictResolution.semesters)];
  const activeConflictPlan = activeConflictPlanOptions.find((option) => (
    activeConflictResolution.conflictPlanKey
      && option.planKey === activeConflictResolution.conflictPlanKey
  )) || (() => {
    const matchingOptions = activeConflictPlanOptions.filter((option) => {
      const variant = parsePlanVariantKey(option.planKey);
      const semesterMatches = conflictSemesters.length === 0
        || getPlannerSemesters(variant.semester).some((semester) => conflictSemesters.includes(String(semester)));
      const modeMatches = !activeConflictResolution.studyMode
        || normalizeStudyMode(variant.studyMode) === normalizeStudyMode(activeConflictResolution.studyMode);
      const specializationMatches = !activeConflictResolution.specialization
        || normalizeSpecializationValue(variant.specialization)
          === normalizeSpecializationValue(activeConflictResolution.specialization);
      return semesterMatches && modeMatches && specializationMatches;
    });
    return matchingOptions.length === 1 ? matchingOptions[0] : null;
  })() || (activeConflictPlanOptions.length === 1 ? activeConflictPlanOptions[0] : null);
  const resolvedCrossPlanTargetPlanValue = crossPlanTargetPlanValue || activeConflictPlan?.value || '';
  const crossPlanTargetPlan = crossPlanOptions.find((option) => (
    option.value === resolvedCrossPlanTargetPlanValue
  ));
  const crossPlanSourceEntries = [
    ...planWithCopies
      .map((entry) => ({
        ...entry,
        ...(planEdits[entry.planEntryId ?? entry.courseId] || {}),
      }))
      .filter((entry) => entry.planEntryId != null),
    ...(activeConflictResolution?.candidateEntry?.planEntryId != null
      ? [activeConflictResolution.candidateEntry]
      : []),
  ];
  const crossPlanSourceScheduleSignature = crossPlanSourceEntries
    .map((entry) => `${entry.planEntryId}:${entry.day}:${entry.time}`)
    .join('|');
  const crossPlanSourceEntry = crossPlanSourceEntries.find((entry) => (
    Number(entry.planEntryId) === Number(crossPlanSourceEntryId)
  ));
  const activeConflictEntryId = crossPlanTargetPlan
    && String(crossPlanTargetPlan.planId) === String(activeConflictResolution?.planId)
    ? activeConflictResolution?.conflictPlanEntryId
      ?? activeConflictResolution?.planEntryId
      ?? activeConflictResolution?.entryId
      ?? activeConflictResolution?.right?.planEntryId
      ?? activeConflictResolution?.right?.entryId
    : null;
  const conflictMatchedTargetEntry = crossPlanTargetEntries.find((entry) => (
    entry.planEntryId != null
      && normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id)
        === normalizePlanCourseId(activeConflictResolution?.courseId)
      && normalizePlanDay(entry.day) === normalizePlanDay(activeConflictResolution?.day)
      && normalizePlanTime(entry.time) === normalizePlanTime(activeConflictResolution?.time)
  ));
  const resolvedCrossPlanTargetEntryId = crossPlanTargetEntryId
    || (activeConflictEntryId == null
      ? String(conflictMatchedTargetEntry?.planEntryId ?? '')
      : String(activeConflictEntryId));
  const crossPlanEntriesForSelection = activeConflictEntryId != null
    && !crossPlanTargetEntries.some((entry) => (
      String(entry.planEntryId) === String(activeConflictEntryId)
    ))
    ? [...crossPlanTargetEntries, {
      planEntryId: activeConflictEntryId,
      courseId: activeConflictResolution?.courseId,
      name: activeConflictResolution?.name || 'Zajęcia',
      day: activeConflictResolution?.day,
      time: activeConflictResolution?.time,
    }]
    : crossPlanTargetEntries;
  const crossPlanTargetEntry = crossPlanEntriesForSelection.find((entry) => (
    Number(entry.planEntryId) === Number(resolvedCrossPlanTargetEntryId)
  ));
  const crossPlanTargetInfo = crossPlanTargetEntry || {
    name: activeConflictResolution?.right?.name
      || activeConflictResolution?.name
      || 'Zajęcia',
    day: activeConflictResolution?.right?.day ?? activeConflictResolution?.day,
    time: activeConflictResolution?.right?.time ?? activeConflictResolution?.time,
  };
  const activeConflictSuggestionKey = activeConflictResolution
    ? [
      activeConflictResolution.candidatePlanKey || '',
      activeConflictResolution.candidatePlanEntryId
        ?? activeConflictResolution.candidateEntryKey
        ?? activeConflictResolution.candidateCourseId
        ?? '',
    ].join('|')
    : '';
  const activeConflictResolutionEntryKey = String(
    activeConflictResolution?.candidateEntryKey
      ?? activeConflictResolution?.candidatePlanEntryId
      ?? ''
  );
  const activeConflictSuggestions = conflictResolutionSuggestions[activeConflictSuggestionKey]
    ?? conflictResolutionSuggestions[activeConflictResolutionEntryKey]
    ?? [];
  const activeConflictEntryTime = activeConflictResolution?.candidateEntry?.time
    || activeConflictResolution?.candidateTime
    || '';
  const activeConflictEntryRange = getPlanTimeRange(activeConflictEntryTime);
  const activeConflictDuration = activeConflictEntryRange.start == null
    || activeConflictEntryRange.end == null
    ? 0
    : activeConflictEntryRange.end - activeConflictEntryRange.start;

  const crossPlanTargetPlanId = crossPlanTargetPlan?.planId;
  const crossPlanTargetPlanKey = crossPlanTargetPlan?.planKey;
  const crossPlanRequestKey = isEditing && activeConflictResolution && crossPlanTargetPlanId && crossPlanTargetPlanKey
    ? `${crossPlanTargetPlanId}|${crossPlanTargetPlanKey}|${activeConflictEntryId ?? ''}`
    : '';
  // Ładowanie wynika z klucza ostatnio wczytanego planu, więc nie ustawiamy go
  // synchronicznie w efekcie.
  const crossPlanLoading = Boolean(crossPlanRequestKey) && crossPlanLoadedKey !== crossPlanRequestKey;

  useEffect(() => {
    if (!crossPlanRequestKey) {
      return undefined;
    }
    let cancelled = false;
    apiFetch(`/plan/structured/${crossPlanTargetPlanId}?planKey=${encodeURIComponent(crossPlanTargetPlanKey)}`)
      .then((result) => {
        if (cancelled) return;
        const variant = result[crossPlanTargetPlanKey];
        const entries = Array.isArray(variant?.plan) ? variant.plan : [];
        const pendingTargetEntryId = pendingCrossPlanTargetEntryIdRef.current;
        if (pendingTargetEntryId) {
          const targetEntry = entries.find((entry) => (
            String(entry.planEntryId) === pendingTargetEntryId
          ));
          if (targetEntry) {
            setCrossPlanTargetEntries(entries);
            setCrossPlanTargetEntryId(pendingTargetEntryId);
          } else if (String(crossPlanTargetPlanId) === String(activeConflictResolution.planId)
            && String(activeConflictEntryId) === pendingTargetEntryId) {
            const conflictEntry = {
              planEntryId: pendingTargetEntryId,
              courseId: activeConflictResolution.courseId,
              name: activeConflictResolution.name || 'Zajęcia',
              day: activeConflictResolution.day,
              time: activeConflictResolution.time,
            };
            setCrossPlanTargetEntries([...entries, conflictEntry]);
            setCrossPlanTargetEntryId(pendingTargetEntryId);
          } else {
            setCrossPlanTargetEntries(entries);
            setCrossPlanStatus('Nie znaleziono już wskazanych zajęć w drugim planie.');
          }
          pendingCrossPlanTargetEntryIdRef.current = null;
        } else {
          setCrossPlanTargetEntries(entries);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setCrossPlanStatus(error.message || 'Nie udało się wczytać zajęć z drugiego planu.');
        }
      })
      .finally(() => {
        if (!cancelled) setCrossPlanLoadedKey(crossPlanRequestKey);
      });
    return () => {
      cancelled = true;
    };
  }, [activeConflictResolution, activeConflictEntryId, crossPlanRequestKey, crossPlanTargetPlanId, crossPlanTargetPlanKey]);

  useEffect(() => {
    if (!dayOverridePlanId || !dayOverridePlanKey) {
      return undefined;
    }
    let cancelled = false;
    apiFetch(`/plan/${dayOverridePlanId}/day-overrides`)
      .then((result) => {
        if (!cancelled) {
          const overrides = result.overrides || [];
          setDayOverrides(overrides);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setDayOverrides([]);
          setDayOverrideStatus(error.message || 'Nie udało się pobrać dni specjalnych.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dayOverridePlanId, dayOverridePlanKey]);

  const handleSaveDayOverride = async (event) => {
    event.preventDefault();
    if (!dayOverrideDate || !dayOverridePlanKey) return;
    setDayOverrideStatus('Zapisywanie dnia specjalnego...');
    try {
      let planId = dayOverridePlanId;
      if (!planId) {
        const latestPlans = await apiFetch('/plan/list');
        const match = latestPlans.find((savedPlan) => savedPlan.planKey === dayOverridePlanKey);
        planId = match?.planId;
      }
      if (!planId) throw new Error('Nie znaleziono zapisanego wariantu planu. Najpierw zapisz lub opublikuj plan.');
      const result = await apiFetch(`/plan/${planId}/day-overrides`, {
        method: 'POST',
        body: JSON.stringify({
          planKey: dayOverridePlanKey,
          date: dayOverrideDate,
          sourceDay: dayOverrideSource,
        }),
      });
      setDayOverrides((current) => [
        ...current.filter((override) => override.date !== result.override.date),
        result.override,
      ]);
      setDayOverrideDate('');
      setDayOverrideStatus('Zapisano dzień specjalny.');
    } catch (error) {
      setDayOverrideStatus(error.message || 'Nie udało się zapisać dnia specjalnego.');
    }
  };

  const handleDeleteDayOverride = async (override) => {
    try {
      await apiFetch(`/plan/${override.planId || dayOverridePlanId}/day-overrides/${override.id}`, { method: 'DELETE' });
      setDayOverrides((current) => current.filter((item) => String(item.id) !== String(override.id)));
      setDayOverrideStatus('Usunięto dzień specjalny.');
    } catch (error) {
      setDayOverrideStatus(error.message || 'Nie udało się usunąć dnia specjalnego.');
    }
  };

  const catalogPlanId = manualPlanId || (isEditing ? editingPlanId : null);
  const catalogPlanKey = manualPlanId ? manualPlanKey : selectedPlanKey;
  const catalogIsManualPlan = Boolean(manualPlanId);
  const manualCatalogRequestKey = catalogPlanId && catalogPlanKey && catalogPlanKey !== '__all__'
    ? `${catalogPlanId}|${catalogPlanKey}`
    : '';

  // Reset stanu katalogu przy zmianie kontekstu planu robimy warunkowo podczas
  // renderu; sam efekt jedynie pobiera dane i aktualizuje stan w callbackach.
  if (!manualCatalogRequestKey && manualCatalogState.key !== '') {
    setManualCatalogState({ key: '', phase: 'idle' });
  } else if (manualCatalogRequestKey && manualCatalogState.key !== manualCatalogRequestKey) {
    setManualCatalogState({ key: manualCatalogRequestKey, phase: 'loading' });
    setManualEntryStatus('');
    setManualLecturerId('');
    setManualLecturerSchedule([]);
    setManualLecturerAvailability({});
    setManualLecturerInsightError('');
  }

  const manualCatalogLoading = Boolean(manualCatalogRequestKey)
    && manualCatalogState.key === manualCatalogRequestKey
    && manualCatalogState.phase === 'loading';
  const manualCatalogLoaded = Boolean(manualCatalogRequestKey)
    && manualCatalogState.key === manualCatalogRequestKey
    && manualCatalogState.phase === 'ready';

  useEffect(() => {
    if (!manualCatalogRequestKey
      || manualCatalogState.key !== manualCatalogRequestKey
      || manualCatalogState.phase !== 'loading') {
      return undefined;
    }
    let cancelled = false;
    const {
      semester = '1',
      specialization = 'Ogólne',
      studyMode: mode = 'STAC',
    } = parsePlanVariantKey(catalogPlanKey);
    const specQuery = specialization === 'Ogólne' ? '' : `&specialization=${encodeURIComponent(specialization)}`;
    Promise.all([
      apiFetch(`/plan/manual/options?semester=${encodeURIComponent(semester)}&studyMode=${encodeURIComponent(mode)}${specQuery}`),
      apiFetch('/plan/options'),
    ]).then(([catalog, options]) => {
      if (cancelled) return;
      setManualCourses(catalog.courses || []);
      setManualRooms(catalog.roomOptions || []);
      setLecturerOptions(options.lecturerOptions || []);
      setManualCatalogState({ key: manualCatalogRequestKey, phase: 'ready' });
      if (catalogIsManualPlan) setEditStatus('Wybierz zajęcia z katalogu, ustaw termin i dodaj je do planu.');
    }).catch((error) => {
      if (cancelled) return;
      const message = error.message || 'Nie udało się pobrać katalogu zajęć.';
      setManualEntryStatus(message);
      showPlanEditError(message);
      setManualCatalogState({ key: manualCatalogRequestKey, phase: 'error' });
    });
    return () => { cancelled = true; };
  }, [manualCatalogRequestKey, manualCatalogState, catalogPlanKey, catalogIsManualPlan, showPlanEditError]);

  const manualLecturerOptions = useMemo(() => {
    const courseLecturerIds = new Set(
      manualCourses
        .map((course) => course.lecturerId)
        .filter((id) => id != null && String(id).trim() !== '')
        .map(String)
    );
    return lecturerOptions.filter((lecturer) => courseLecturerIds.has(String(lecturer.value)));
  }, [manualCourses, lecturerOptions]);

  const insightPlanId = catalogPlanId;
  const insightPlanKey = catalogPlanKey;

  useEffect(() => {
    if (!insightPlanId || !manualLecturerId) return undefined;

    let cancelled = false;
    const { semester, studyMode = 'STAC' } = parsePlanVariantKey(insightPlanKey);
    const scheduleQuery = new URLSearchParams({
      lecturerId: manualLecturerId,
      excludePlanId: String(insightPlanId),
      semester,
      studyMode,
    });
    Promise.resolve().then(() => {
      if (cancelled) return null;
      setManualLecturerSchedule([]);
      setManualLecturerAvailability({});
      setManualLecturerInsightLoading(true);
      setManualLecturerInsightError('');
      return Promise.allSettled([
        apiFetch(`/plan/manual/lecturer-schedule?${scheduleQuery.toString()}`),
        apiFetch(`/plan/wykladowca/${encodeURIComponent(manualLecturerId)}/availability`),
      ]);
    }).then(async (responses) => {
      if (cancelled || !responses) return;
      const [scheduleResponse, availabilityResponse] = responses;

      const errors = [];
      if (scheduleResponse.status === 'fulfilled') {
        setManualLecturerSchedule(Array.isArray(scheduleResponse.value.entries) ? scheduleResponse.value.entries : []);
      } else {
        setManualLecturerSchedule([]);
        errors.push(`Nie udało się pobrać zaplanowanych godzin wykładowcy: ${scheduleResponse.reason?.message || 'błąd pobierania.'}`);
      }

      if (availabilityResponse.status === 'fulfilled') {
        const availabilityResult = availabilityResponse.value;
        const {
          semester,
          specialization = 'Ogólne',
          studyMode: mode = 'STAC',
        } = parsePlanVariantKey(insightPlanKey);
        const now = new Date();
        const year = now.getFullYear();
        const academicYear = now.getMonth() >= 9 ? `${year}/${year + 1}` : `${year - 1}/${year}`;
        const normalizeAcademicYear = (value) => {
          const match = String(value || '').trim().match(/^(\d{4})\/(\d{2}|\d{4})$/);
          return match
            ? `${match[1]}/${match[2].length === 2 ? `${match[1].slice(0, 2)}${match[2]}` : match[2]}`
            : String(value || '').trim();
        };
        const normalizeMode = (value) => ['NST', 'NSTAC'].includes(String(value || '').trim().toUpperCase()) ? 'NSTAC' : 'STAC';
        const requestedSpecialization = normalizeSpecializationValue(specialization);
        const specializationMatches = (item) => normalizeSpecializationValue(item.specjalnosc || '') === requestedSpecialization;
        const proposals = (Array.isArray(availabilityResult.all) ? availabilityResult.all : [])
          .filter((item) => (
            (String(item.semestr_numer).toUpperCase() === 'ALL' || String(item.semestr_numer) === semester)
            && normalizeMode(item.tryb_studiow) === normalizeMode(mode)
            && (specializationMatches(item) || !String(item.specjalnosc || '').trim())
          ))
          .sort((left, right) => (
            Number(normalizeAcademicYear(right.rok_akademicki) === academicYear)
              - Number(normalizeAcademicYear(left.rok_akademicki) === academicYear)
            || Number(String(right.semestr_numer).toUpperCase() === 'ALL')
              - Number(String(left.semestr_numer).toUpperCase() === 'ALL')
            || Number(!specializationMatches(left))
              - Number(!specializationMatches(right))
            || Number(Boolean(right.proposed?.availability))
              - Number(Boolean(left.proposed?.availability))
          ));
        let selectedAvailability = proposals[0]?.proposed?.availability
          || proposals[0]?.approved
          || {};

        if (Object.keys(selectedAvailability).length === 0) {
          const exactQueries = [
            `rok_akademicki=${encodeURIComponent(academicYear)}&semestr_numer=ALL&tryb_studiow=${encodeURIComponent(normalizeMode(mode))}`,
            `rok_akademicki=${encodeURIComponent(academicYear)}&semestr_numer=${encodeURIComponent(semester)}&tryb_studiow=${encodeURIComponent(normalizeMode(mode))}&specjalnosc=${encodeURIComponent(requestedSpecialization || '')}`,
          ];
          for (const query of exactQueries) {
            try {
              const exact = await apiFetch(`/plan/wykladowca/${encodeURIComponent(manualLecturerId)}/availability?${query}`);
              selectedAvailability = exact.proposed?.availability || exact.approved || {};
              if (Object.keys(selectedAvailability).length > 0) break;
            } catch {
              // Continue with the next exact availability variant.
            }
          }
        }
        setManualLecturerAvailability(selectedAvailability);
      } else {
        setManualLecturerAvailability({});
        errors.push(`Nie udało się pobrać dostępności wykładowcy: ${availabilityResponse.reason?.message || 'błąd pobierania.'}`);
      }

      const message = errors.join(' ');
      setManualLecturerInsightError(message);
      if (message) showPlanEditError(message);
    }).catch((error) => {
      if (cancelled) return;
      setManualLecturerSchedule([]);
      setManualLecturerAvailability({});
      const message = error.message || 'Nie udało się przetworzyć danych wykładowcy.';
      setManualLecturerInsightError(message);
      showPlanEditError(message);
    }).finally(() => {
      if (!cancelled) setManualLecturerInsightLoading(false);
    });

    return () => { cancelled = true; };
  }, [insightPlanId, insightPlanKey, manualLecturerId, showPlanEditError]);

  const manualLecturerHighlights = useMemo(() => {
    if (!manualLecturerId) return {};
    const highlights = {};
    const markPeriod = (dayValue, startValue, endValue, type) => {
      const dayKey = normalizeScheduleDay(dayValue);
      const start = getPlanTimeRange(`${String(startValue || '').slice(0, 5)}-${String(endValue || '').slice(0, 5)}`).start;
      const end = getPlanTimeRange(`${String(startValue || '').slice(0, 5)}-${String(endValue || '').slice(0, 5)}`).end;
      if (!dayKey || start == null || end == null || start >= end) return;
      for (let minute = Math.floor(start / 15) * 15; minute < end; minute += 15) {
        const slotStart = minute;
        if (Math.max(start, slotStart) >= Math.min(end, slotStart + 15)) continue;
        const key = `${dayKey}|${formatTime(slotStart)}`;
        if (type === 'booked' || !highlights[key]) highlights[key] = type;
      }
    };

    manualLecturerSchedule.forEach((entry) => {
      markPeriod(entry.day, entry.startTime, entry.endTime, 'booked');
    });
    Object.entries(manualLecturerAvailability || {}).forEach(([day, config]) => {
      if (day.includes('|') && config === true) {
        const [slotDay, slotTime] = day.split('|');
        const slotStart = getPlanTimeRange(`${slotTime}-${slotTime}`).start;
        markPeriod(
          slotDay,
          slotTime,
          slotStart == null ? slotTime : formatTime(slotStart + 15),
          'proposed'
        );
        return;
      }
      if (day === 'slots' && config && typeof config === 'object') {
        Object.entries(config).forEach(([slotKey, enabled]) => {
          if (enabled !== true) return;
          const [slotDay, slotTime] = String(slotKey).split('|');
          const slotStart = getPlanTimeRange(`${slotTime}-${slotTime}`).start;
          markPeriod(
            slotDay,
            slotTime,
            slotStart == null ? slotTime : formatTime(slotStart + 15),
            'proposed'
          );
        });
        return;
      }
      if (!config || typeof config !== 'object') return;
      if (config.enabled === false) return;
      if (Array.isArray(config.segments)) {
        config.segments.forEach((segment) => {
          markPeriod(day, segment.start, segment.end, 'proposed');
        });
        return;
      }
    });
    return highlights;
  }, [manualLecturerId, manualLecturerSchedule, manualLecturerAvailability]);

  const refreshOtherPlanConflicts = useCallback(() => {
    setConflictRefreshKey((current) => current + 1);
  }, []);
  const checkedOtherPlanConflictEntryKeys = otherPlanConflictCheck?.identity === otherPlanConflictIdentity
    ? otherPlanConflictCheck.conflicts.flatMap((conflict) => {
      const matchingEntry = planWithCopies
        .map((entry) => {
          const itemId = entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id;
          return { ...entry, ...(planEdits[entry.planEntryId ?? itemId] || {}) };
        })
        .find((entry) => matchesScheduleEntryConflict(entry, conflict));
      return getScheduleEntryHighlightKeys(matchingEntry);
    })
    : [];
  useEffect(() => {
    const targetPlanId = manualPlanId || editingPlanId;

    let cancelled = false;
    Promise.resolve()
      .then(() => {
        if (cancelled) return null;
        setOtherPlanConflictCheck(null);
        setConflictResolutionSuggestions({});
        if (targetPlanId) {
          return [{
            planId: targetPlanId,
            planKey: manualPlanId
              ? manualPlanKey
              : selectedPlanKey === '__all__' ? '__all__' : selectedPlanKey,
          }];
        }
        return apiFetch('/plan/list?currentOnly=true').then(async (response) => {
          if (!response.ok) throw new Error('Nie udało się pobrać aktualnych planów do sprawdzenia kolizji.');
          const currentPlans = await response.json();
          const visiblePlanKeys = selectedPlanKey === '__all__' ? planKeys : [selectedPlanKey];
          return currentPlans
            .filter((entry) => visiblePlanKeys.includes(entry.planKey))
            .map(({ planId, planKey }) => ({ planId, planKey }));
        });
      })
      .then((planSelections) => {
        if (cancelled || !planSelections?.length) return null;
        return Promise.all(planSelections.map(({ planId, planKey }) => (
          apiFetch(`/plan/${planId}/check-conflicts`, {
            method: 'POST',
            body: JSON.stringify({ planKey }),
          })
        )));
      })
      .then((results) => {
        if (cancelled || !results) return;
        const conflictResults = results.map((result) => {
          if (!result.ok) throw new Error('Nie udało się sprawdzić kolizji w jednym z aktualnych planów.');
          return result;
        });
        return Promise.all(conflictResults.map((result) => result.json()));
      })
      .then((results) => {
        if (cancelled || !results) return;
        const conflicts = new Map();
        results.flatMap((result) => result.conflicts || []).forEach((conflict) => {
          const key = [
            conflict.candidatePlanKey ?? '',
            conflict.candidatePlanEntryId ?? conflict.candidateCourseId ?? conflict.candidateEntryKey ?? '',
            conflict.planId ?? '',
            conflict.courseId ?? '',
            conflict.day ?? '',
            conflict.time ?? '',
            (conflict.resources || []).join(','),
          ].join('|');
          conflicts.set(key, conflict);
        });
        setOtherPlanConflictCheck({
          identity: otherPlanConflictIdentity,
          conflicts: [...conflicts.values()],
          checkedEntries: results.reduce((total, result) => total + (Number(result.checkedEntries) || 0), 0),
        });
      })
      .catch((error) => {
        if (cancelled) return;
        const message = error.message || 'Nie udało się sprawdzić konfliktów z innymi planami.';
        setEditStatus(message);
        showPlanEditError(message);
      });

    return () => { cancelled = true; };
  }, [
    editingPlanId,
    isEditing,
    manualPlanId,
    manualPlanKey,
    otherPlanConflictIdentity,
    planKeys,
    crossPlanSourceScheduleSignature,
    conflictRefreshKey,
    selectedPlanKey,
    showPlanEditError,
  ]);
  const getCurrentConflictEntry = (conflict) => {
    const candidatePlanEntryId = conflict.candidatePlanEntryId
      ?? (conflict.candidateCourseId == null ? conflict.candidateEntryKey : null);
    const entryById = candidatePlanEntryId == null
      ? null
      : crossPlanSourceEntries.find((entry) => (
        String(entry.planEntryId) === String(candidatePlanEntryId)
      ));
    if (entryById) return entryById;

    if (conflict.candidateCourseId == null || !conflict.candidateDay || !conflict.candidateTime) return null;
    return planWithCopies
      .map((entry) => {
        const itemId = entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id;
        return { ...entry, ...(planEdits[entry.planEntryId ?? itemId] || {}) };
      })
      .find((entry) => (
        normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id)
          === normalizePlanCourseId(conflict.candidateCourseId)
        && normalizePlanDay(entry.day) === normalizePlanDay(conflict.candidateDay)
        && normalizePlanTime(entry.time) === normalizePlanTime(conflict.candidateTime)
      )) || null;
  };
  const getConflictSuggestionKey = (conflict) => [
    conflict.candidatePlanKey || '',
    conflict.candidatePlanEntryId ?? conflict.candidateEntryKey ?? conflict.candidateCourseId ?? '',
  ].join('|');

  const handleConflictDialogDragStart = (event) => {
    if (event.target.closest('button')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    conflictDialogDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: conflictDialogOffset.x,
      originY: conflictDialogOffset.y,
    };
  };

  const handleConflictDialogDragMove = (event) => {
    const drag = conflictDialogDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setConflictDialogOffset({
      x: drag.originX + event.clientX - drag.startX,
      y: drag.originY + event.clientY - drag.startY,
    });
  };

  const handleConflictDialogDragEnd = (event) => {
    const drag = conflictDialogDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    conflictDialogDragRef.current = null;
  };

  const handleOpenConflictResolution = async (conflict, selectedEntry = null) => {
    const targetPlanId = manualPlanId
      || editingPlanId
      || selectedEntry?.planId
      || conflict.left?.planId;
    const entryKey = String(
      selectedEntry?.planEntryId
        ?? selectedEntry?.courseId
        ?? selectedEntry?.sourceId
        ?? conflict.candidateEntryKey
        ?? conflict.candidatePlanEntryId
        ?? conflict.candidateCourseId
        ?? ''
    );
    const planKey = conflict.candidatePlanKey
      || (manualPlanId ? manualPlanKey : selectedPlanKey);
    if (!targetPlanId || !entryKey || !planKey || planKey === '__all__') return;

    const suggestionKey = getConflictSuggestionKey(conflict);
    let sourceEntry = selectedEntry || getCurrentConflictEntry(conflict);
    const rawCandidateCourseId = sourceEntry?.courseId
      ?? sourceEntry?.sourceId
      ?? conflict.candidateCourseId;
    const normalizedCandidateCourseId = normalizePlanCourseId(rawCandidateCourseId);
    const candidateCourseId = /^\d+$/.test(normalizedCandidateCourseId)
      ? Number(normalizedCandidateCourseId)
      : null;
    const resolutionConflict = {
      ...conflict,
      candidateEntry: sourceEntry,
      candidateEntryKey: entryKey,
      candidatePlanEntryId: sourceEntry?.planEntryId ?? conflict.candidatePlanEntryId,
      candidateCourseId: candidateCourseId ?? conflict.candidateCourseId,
      candidateDay: sourceEntry?.day ?? conflict.candidateDay,
      candidateTime: sourceEntry?.time ?? conflict.candidateTime,
    };
    setActiveConflictResolution({ ...resolutionConflict, conflictIdentity: otherPlanConflictIdentity });
    setConflictDialogOffset({ x: 0, y: 0 });
    setConflictResolutionMessage('');
    setConflictResolutionSuggestions((current) => ({
      ...current,
      [suggestionKey]: undefined,
      [entryKey]: undefined,
    }));
    setCrossPlanSourceEntryId('');
    setCrossPlanTargetPlanValue('');
    setCrossPlanTargetEntryId('');
    setCrossPlanTargetEntries([]);
    setCrossPlanTargetDay('');
    setCrossPlanTargetStartTime('');
    setCrossPlanStatus('');
    pendingCrossPlanTargetEntryIdRef.current = null;
    setShowCrossPlanSwap(true);
    setCrossPlanOptionsLoading(true);
    setCrossPlanOptions([]);
    const sourceDayKey = resolvePlanDayKey(sourceEntry?.day);
    const sourceStartTime = String(sourceEntry?.startTime || sourceEntry?.time || '')
      .split('-')[0].trim().slice(0, 5);
    setCrossPlanTargetDay(dayLabels[sourceDayKey] || sourceEntry?.day || '');
    setCrossPlanTargetStartTime(sourceStartTime);
    const sourcePlanEntryId = sourceEntry?.planEntryId ?? conflict.candidateEntryKey;
    if (sourcePlanEntryId != null && Number(sourcePlanEntryId) > 0) {
      setCrossPlanSourceEntryId(String(sourcePlanEntryId));
    }
    if (!isEditing) {
      setShowCrossPlanSwap(false);
      setCrossPlanOptionsLoading(false);
      setConflictResolutionMessage('Włącz edycję planu, aby podświetlić dostępne terminy i zastosować rozwiązanie.');
      return;
    }
    setResolvingConflictEntryKey(suggestionKey);
    try {
      const requests = [
        apiFetch(`/plan/${targetPlanId}/conflict-resolutions`, {
          method: 'POST',
          body: JSON.stringify({
            planKey,
            candidateEntryKey: entryKey,
            candidatePlanEntryId: resolutionConflict.candidatePlanEntryId ?? null,
            candidateCourseId,
            candidateDay: resolutionConflict.candidateDay,
            candidateStartTime: getPlanEntryStartTime(sourceEntry)
              || String(conflict.candidateTime || '').split('-')[0].trim().slice(0, 5),
          }),
        }),
        apiFetch('/plan/list?currentOnly=true'),
        apiFetch(`/plan/structured/${targetPlanId}?planKey=${encodeURIComponent(planKey)}`),
      ];
      const [suggestionsResult, plansResult, sourcePlanResult] = await Promise.allSettled(requests);

      if (suggestionsResult.status === 'fulfilled') {
        const suggestions = suggestionsResult.value.suggestions || [];
        setConflictResolutionSuggestions((current) => ({
          ...current,
          [suggestionKey]: suggestions,
          [entryKey]: suggestions,
        }));
      } else {
        const message = suggestionsResult.reason?.message
          || 'Nie udało się znaleźć propozycji rozwiązania konfliktu.';
        setConflictResolutionMessage(message);
        setEditStatus(message);
      }

      if (sourcePlanResult.status === 'fulfilled') {
        const sourceVariant = sourcePlanResult.value[planKey];
        const sourceEntries = Array.isArray(sourceVariant?.plan) ? sourceVariant.plan : [];
        const resolvedSourceEntry = sourceEntries.find((entry) => (
          resolutionConflict.candidatePlanEntryId != null
          && String(entry.planEntryId) === String(resolutionConflict.candidatePlanEntryId)
        )) || sourceEntries.find((entry) => (
          resolutionConflict.candidateCourseId != null
          && normalizePlanCourseId(entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id)
            === normalizePlanCourseId(resolutionConflict.candidateCourseId)
          && normalizePlanDay(entry.day) === normalizePlanDay(resolutionConflict.candidateDay)
          && normalizePlanTime(entry.time) === normalizePlanTime(resolutionConflict.candidateTime)
        )) || sourceEntries.find((entry) => (
          resolutionConflict.candidateCourseId == null
          && String(entry.planEntryId ?? entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id)
            === entryKey
        ));
        if (resolvedSourceEntry) {
          sourceEntry = resolvedSourceEntry;
          setActiveConflictResolution((current) => current
            ? { ...current, candidateEntry: resolvedSourceEntry }
            : current);
          if (resolvedSourceEntry.planEntryId != null) {
            setCrossPlanSourceEntryId(String(resolvedSourceEntry.planEntryId));
          }
          const resolvedSourceDayKey = resolvePlanDayKey(resolvedSourceEntry.day);
          const resolvedSourceStartTime = getPlanEntryStartTime(resolvedSourceEntry);
          setCrossPlanTargetDay((current) => current
            || dayLabels[resolvedSourceDayKey]
            || resolvedSourceEntry.day
            || '');
          setCrossPlanTargetStartTime((current) => current || resolvedSourceStartTime);
        }
      }

      if (plansResult.status === 'fulfilled') {
        const currentPlans = Array.isArray(plansResult.value) ? plansResult.value : [];
        setCrossPlanOptions(currentPlans);
        const eligiblePlans = currentPlans.filter((option) => (
          String(option.planId) !== String(targetPlanId)
          && String(option.planId) !== String(crossPlanCurrentPlanId)
        ));
        let targetPlanResults = [];
        let matchedTarget = null;
        if (eligiblePlans.length > 0) {
          targetPlanResults = await Promise.allSettled(eligiblePlans.map(async (option) => {
            const result = await apiFetch(
              `/plan/structured/${option.planId}?planKey=${encodeURIComponent(option.planKey)}`
            );
            const variant = result[option.planKey];
            const entries = Array.isArray(variant?.plan) ? variant.plan : [];
            return {
              option,
              entries,
            };
          }));
          const targetPlanEntries = targetPlanResults
            .filter((result) => result.status === 'fulfilled')
            .flatMap((result) => result.value.entries.map((entry) => ({
              option: result.value.option,
              entry,
            })));
          const conflictPlanEntryId = conflict.conflictPlanEntryId
            ?? conflict.planEntryId
            ?? conflict.entryId
            ?? conflict.right?.planEntryId
            ?? conflict.right?.entryId;
          matchedTarget = targetPlanEntries.find(({ option, entry }) => (
            String(option.planId) === String(conflict.planId)
            && conflictPlanEntryId != null
            && String(entry.planEntryId) === String(conflictPlanEntryId)
          )) || targetPlanEntries.find(({ option, entry }) => {
            if (String(option.planId) !== String(conflict.planId)) return false;
            if (conflict.conflictPlanKey && option.planKey !== conflict.conflictPlanKey) return false;
            const entryCourseId = entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id;
            return normalizePlanCourseId(entryCourseId) === normalizePlanCourseId(conflict.courseId)
              && normalizePlanDay(entry.day) === normalizePlanDay(conflict.day)
              && normalizePlanTime(entry.time) === normalizePlanTime(conflict.time);
          }) || null;
          if (!matchedTarget && conflictPlanEntryId != null) {
            const conflictPlanOptions = currentPlans.filter((option) => (
              String(option.planId) === String(conflict.planId)
            ));
            const conflictSemesters = (conflict.semesters || []).map(String);
            const modeAndSpecializationMatches = conflictPlanOptions.filter((option) => {
              const variant = parsePlanVariantKey(option.planKey);
              const semesterMatches = getPlannerSemesters(variant.semester)
                .some((semester) => conflictSemesters.includes(String(semester)));
              const modeMatches = !conflict.studyMode
                || normalizeStudyMode(variant.studyMode) === normalizeStudyMode(conflict.studyMode);
              const specializationMatches = !conflict.specialization
                || normalizeSpecializationValue(variant.specialization)
                  === normalizeSpecializationValue(conflict.specialization);
              return semesterMatches && modeMatches && specializationMatches;
            });
            const semesterMatches = conflictPlanOptions.filter((option) => (
              getPlannerSemesters(parsePlanVariantKey(option.planKey).semester)
                .some((semester) => conflictSemesters.includes(String(semester)))
            ));
            const selectedConflictPlan = conflictPlanOptions.find((option) => (
              conflict.conflictPlanKey && option.planKey === conflict.conflictPlanKey
            )) || (modeAndSpecializationMatches.length === 1
              ? modeAndSpecializationMatches[0]
              : null)
              || (semesterMatches.length === 1 ? semesterMatches[0] : null)
              || (conflictPlanOptions.length === 1 ? conflictPlanOptions[0] : null);
            if (selectedConflictPlan) {
              matchedTarget = {
                option: selectedConflictPlan,
                entry: {
                  planEntryId: conflictPlanEntryId,
                  courseId: conflict.courseId,
                  name: conflict.name || 'Zajęcia',
                  day: conflict.day,
                  time: conflict.time,
                },
              };
            }
          }
        }

        if (matchedTarget) {
          const targetEntryId = matchedTarget.entry.planEntryId
            ?? conflict.conflictPlanEntryId
            ?? conflict.planEntryId
            ?? conflict.entryId
            ?? conflict.right?.planEntryId;
          if (targetEntryId == null) {
            setCrossPlanStatus('Nie udało się jednoznacznie wskazać ID zajęć powodujących konflikt.');
            return;
          }
          pendingCrossPlanTargetEntryIdRef.current = String(targetEntryId);
          const matchedVariant = targetPlanResults.find((result) => (
            result.status === 'fulfilled'
            && result.value.option.value === matchedTarget.option.value
          ));
          const entriesForTargetPlan = matchedVariant?.value.entries || [];
          const resolvedTargetEntry = entriesForTargetPlan.find((entry) => (
            String(entry.planEntryId) === String(targetEntryId)
          )) || { ...matchedTarget.entry, planEntryId: targetEntryId };
          setCrossPlanTargetEntries(entriesForTargetPlan.some((entry) => (
            String(entry.planEntryId) === String(targetEntryId)
          ))
            ? entriesForTargetPlan
            : [...entriesForTargetPlan, resolvedTargetEntry]);
          setCrossPlanTargetEntryId(String(targetEntryId));
          setCrossPlanTargetPlanValue(matchedTarget.option.value);
          setCrossPlanStatus(`Automatycznie wskazano blok powodujący konflikt: ${matchedTarget.entry.fullName || matchedTarget.entry.name || matchedTarget.entry.subject || 'Zajęcia'} — ${matchedTarget.option.label}`);
        } else {
          setCrossPlanStatus('Nie udało się jednoznacznie wskazać bloku powodującego konflikt. Wybierz plan i zajęcia ręcznie.');
        }
      } else {
        setCrossPlanStatus(plansResult.reason?.message || 'Nie udało się pobrać bieżących planów do zamiany.');
      }
    } catch (error) {
      const message = error.message || 'Nie udało się otworzyć rozwiązywania konfliktu.';
      setConflictResolutionMessage(message);
      setCrossPlanStatus(message);
    } finally {
      setResolvingConflictEntryKey('');
      setCrossPlanOptionsLoading(false);
    }
  };
  const handleApplyConflictResolution = async (conflict, suggestion) => {
    const entryKey = String(conflict.candidateEntryKey ?? '');
    const entry = conflict.candidateEntry || getCurrentConflictEntry(conflict);
    if (!entry || !entryKey) {
      const message = 'Nie udało się wskazać bloku zajęć do przeniesienia. Zamknij okno i ponownie otwórz rozwiązywanie konfliktu.';
      setConflictResolutionMessage(message);
      setEditStatus(message);
      showPlanEditError(message);
      return;
    }
    const planKey = conflict.candidatePlanKey
      || (manualPlanId ? manualPlanKey : selectedPlanKey);
    const moved = await handleMoveEntry(
      entry,
      suggestion.day,
      suggestion.startTime,
      undefined,
      { validateConflictResolution: true, planKey }
    );
    if (moved) {
      setConflictResolutionSuggestions((current) => ({
        ...current,
        [getConflictSuggestionKey(conflict)]: undefined,
        [entryKey]: undefined,
      }));
      setConflictResolutionMessage('');
      setActiveConflictResolution(null);
      setShowCrossPlanSwap(false);
    }
  };
  const conflictingEntryKeys = new Set([
    ...checkedOtherPlanConflictEntryKeys,
  ]);

  const manualPlanEntries = planWithCopies.map((entry) => {
    const itemId = entry.courseId ?? entry.sourceId ?? entry.id ?? entry.zajecia_id;
    return { ...entry, ...(planEdits[entry.planEntryId ?? itemId] || {}) };
  });
  const manualPlanMetrics = calculateManualPlanMetrics({
    courses: manualCourses,
    entries: manualPlanEntries,
    studyMode: currentStudyMode,
  });
  const activeConflictCheck = otherPlanConflictCheck?.identity === otherPlanConflictIdentity
    ? otherPlanConflictCheck
    : null;
  const manualPlanHours = calculateManualPlanHours({
    courses: manualCourses,
    entries: manualPlanEntries,
    semester: (manualPlanId ? manualPlanKey : selectedPlanKey).split('|')[0],
  });
  const manualAddableCourses = manualCourses.filter((course) => (
    !planWithCopies.some((entry) => String(entry.courseId ?? entry.sourceId ?? entry.id) === String(course.courseId))
    && (manualPlanId || [...unscheduledCourseIds].some((id) => (
      id === String(course.courseId) || id.startsWith(`${course.courseId}-`)
    )))
  ));

  const filterablePlanEntries = [...planWithCopies, ...dayOverrideCopies].map((item) => {
    const itemId = item.courseId ?? item.sourceId ?? item.id ?? item.zajecia_id;
    const entry = item.isDayOverrideCopy
      ? { ...item }
      : {
        ...item,
        ...(planEdits[item.planEntryId ?? itemId] || {}),
      };
    const lecturerId = resolvePlanEntryLecturerId(entry, lecturerOptions);
    return lecturerId == null ? entry : { ...entry, lecturerId };
  });
  const planViewFilterOptions = getPlanViewFilterOptions([...filterablePlanEntries], lecturerOptions);
  const { groups } = planViewFilterOptions;
  const lecturerFilterOptions = planViewFilterOptions.lecturers;
  const roomFilterOptions = planViewFilterOptions.rooms;

  // Aktywne filtry są wartościami pochodnymi: gdy wybrana opcja zniknie z listy,
  // filtr wraca do "wszystkie" bez dodatkowego efektu i przerysowania.
  const activeGroupFilter = selectedGroup !== 'all' && groups.includes(selectedGroup)
    ? selectedGroup
    : 'all';
  const activeLecturerFilter = selectedLecturerFilter !== 'all'
    && lecturerFilterOptions.some((option) => option.value === selectedLecturerFilter)
    ? selectedLecturerFilter
    : 'all';
  const activeRoomFilter = selectedRoomFilter !== 'all'
    && roomFilterOptions.some((option) => option.value === selectedRoomFilter)
    ? selectedRoomFilter
    : 'all';
  const scheduleSelectedLecturerId = isEditing
    ? manualLecturerId
    : String(activeLecturerFilter || '').startsWith('lecturer:')
      ? String(activeLecturerFilter).slice('lecturer:'.length)
      : (() => {
        if (String(activeLecturerFilter || '').startsWith('lecturer-name:')) {
          const normalizedName = String(activeLecturerFilter).slice('lecturer-name:'.length);
          return lecturerOptions.find((option) => (
            normalizeLecturerName(option.label) === normalizedName
          ))?.value || '';
        }
        return '';
      })();

  const filteredPlan = (() => {
    const visiblePlan = filterPlanViewEntries([...filterablePlanEntries], {
      group: activeGroupFilter,
      lecturer: activeLecturerFilter,
      room: activeRoomFilter,
    }, lecturerOptions);
    return visiblePlan.map((item) => {
      const itemId = item.courseId ?? item.sourceId ?? item.id ?? item.zajecia_id;
      const itemKey = item.planEntryId ?? itemId;
      const edit = planEdits[itemKey];
      return {
        ...item,
        ...(!item.isDayOverrideCopy && edit?.day != null ? { day: edit.day } : {}),
        ...(edit?.time != null ? { time: edit.time } : {}),
        ...(edit?.duration != null ? { duration: edit.duration } : {}),
        ...(edit?.widthWeight != null ? { widthWeight: edit.widthWeight } : {}),
        ...(edit?.manualLane != null ? { manualLane: edit.manualLane } : {}),
        ...(Object.prototype.hasOwnProperty.call(planOrderEdits, itemKey)
          ? { manualOrderKey: planOrderEdits[itemKey]?.manualOrderKey, manualOrder: planOrderEdits[itemKey]?.manualOrder }
          : {}),
        ...(edit?.type ? { type: edit.type } : {}),
        ...(edit?.group != null ? { group: edit.group } : {}),
        comment: planComments[itemKey] ?? item.comment ?? '',
          lecturer: edit?.lecturer ?? item.lecturer,
          lecturerId: edit?.lecturerId ?? item.lecturerId,
      };
    });
  })();

  const scheduleLecturerIds = [...new Set(
    filteredPlan
      .map((item) => item.lecturerId ?? item.wykladowca_id
        ?? item.lecturer_id ?? item.idwykladowca)
      .filter((id) => id != null && String(id).trim() !== '')
      .map(String)
  )];
  const scheduleLecturerIdsKey = scheduleLecturerIds.join(',');

  useEffect(() => {
    let cancelled = false;
    const lecturerIds = scheduleLecturerIdsKey ? scheduleLecturerIdsKey.split(',') : [];
    const missingIds = lecturerIds.filter((id) => (
      !Object.prototype.hasOwnProperty.call(scheduleLecturerAvailabilityById, id)
    ));
    if (missingIds.length === 0) return undefined;

    Promise.allSettled(missingIds.map(async (id) => {
      const result = await apiFetch(`/plan/wykladowca/${encodeURIComponent(id)}/availability`);
      if (!Array.isArray(result.all)) {
        throw new Error('Nieprawidłowa odpowiedź serwera z dostępnością.');
      }
      return result.all;
    })).then((results) => {
      if (cancelled) return;
      const loadedAvailability = {};
      results.forEach((result, index) => {
        const lecturerId = missingIds[index];
        loadedAvailability[lecturerId] = result.status === 'fulfilled'
          ? { records: result.value, error: '' }
          : {
            records: [],
            error: result.reason?.message || 'Nie udało się pobrać dostępności.',
          };
      });
      setScheduleLecturerAvailabilityById((current) => ({
        ...current,
        ...loadedAvailability,
      }));
    });

    return () => { cancelled = true; };
  }, [scheduleLecturerAvailabilityById, scheduleLecturerIdsKey]);

  const scheduleAvailabilityErrors = scheduleLecturerIds
    .map((id) => {
      const error = scheduleLecturerAvailabilityById[id]?.error;
      return error ? `Prowadzący ${id}: ${error}` : '';
    })
    .filter(Boolean);

  const schedule = (() => {
    const planItems = filteredPlan;
    if (!Array.isArray(planItems)) return [];

    const defaultDaysOrder = (currentStudyMode === 'STAC' || currentStudyMode === 'ST') ? fullTimeDaysOrder : partTimeDaysOrder;
    const copiedDays = planItems
      .filter((item) => item.isDayOverrideCopy)
      .map((item) => [item.day, item.day_of_week, item.dayOfWeek]
        .map(normalizeScheduleDay)
        .find(Boolean))
      .filter((day) => day && !defaultDaysOrder.includes(day));
    const daysOrder = [...defaultDaysOrder, ...new Set(copiedDays)];


    const timeToMinutes = (timeStr) => {
      if (!timeStr) return 0;
      const [h, m] = timeStr.split(':').map(Number);
      return h * 60 + m;
    };

    const parseDurationToMinutes = (value, startTime, endTime) => {
      if (value != null) {
        if (typeof value === 'number') return value;
        if (typeof value === 'string') {
          const trimmed = value.trim().toLowerCase();
          if (trimmed.endsWith('min')) return parseInt(trimmed, 10);
          if (trimmed.endsWith('h')) return parseFloat(trimmed) * 60;
          const hMatch = trimmed.match(/(\d+)h(?:\s*(\d+)min)?/);
          if (hMatch) return Number(hMatch[1]) * 60 + (hMatch[2] ? Number(hMatch[2]) : 0);
        }
      }
      if (startTime && endTime) {
        const s = timeToMinutes(startTime);
        const e = timeToMinutes(endTime);
        if (!Number.isNaN(s) && !Number.isNaN(e) && e > s) return e - s;
      }
      return 90;
    };

    const normalizeClassType = (type) => {
      if (!type) return 'other';
      const value = String(type).toLowerCase();
      if (value.includes('wyk')) return 'lecture';
      if (value.includes('ćwic') || value.includes('cwic') || value.includes('cwicz')) return 'exercise';
      if (value.includes('lab') || value.includes('labor')) return 'lab';
      if (value.includes('proj')) return 'lab';
      if (value.includes('sem')) return 'lab';
      return 'other';
    };

    const planWithDuration = planItems.map((rawItem) => {
      const item = normalizeScheduleEntryForDisplay(rawItem);
      const timeRaw = item.time || item.startTime || item.czas || '';
      const parts = timeRaw.split('-').map((t) => t.trim()).filter(Boolean);
      const start = parts[0] || '';
      const end = parts[1] || '';
      const durationInMinutes = parseDurationToMinutes(item.duration, start, end);
      const dayValues = [item.day, item.day_of_week, item.dayOfWeek];
      const dayKey = dayValues.map(normalizeScheduleDay).find(Boolean) || null;
      const rawType = item.type || item.typ || '';
      const planType = normalizeClassType(rawType);
      return { ...item, start, end, duration: durationInMinutes, dayKey, planType };
    });

    const scheduleStartMinutes = 7 * 60;
    const scheduleEndMinutes = 21 * 60;

    const slots = [];
    for (let h = 7; h < 21; h += 1) {
      for (let m = 0; m < 60; m += 15) {
        slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
      }
    }

    const grid = slots.map((slotTime) => {
      const row = { time: slotTime };
      daysOrder.forEach((day) => {
        row[day] = { items: [], covered: false, rowSpan: 1 };
      });
      return row;
    });

    // Group items per day so we can ensure a 15-minute break between consecutive classes
    const itemsByDay = {};
    planWithDuration.forEach((item) => {
      if (!item.dayKey || !item.start || !item.duration) return;
      const startMinutes = timeToMinutes(item.start);
      if (startMinutes < scheduleStartMinutes || startMinutes >= scheduleEndMinutes) return;
      if (!itemsByDay[item.dayKey]) itemsByDay[item.dayKey] = [];
      itemsByDay[item.dayKey].push({ ...item, startMinutes });
    });

    Object.keys(itemsByDay).forEach((dayKey) => {
      const list = itemsByDay[dayKey].sort((a, b) => a.startMinutes - b.startMinutes);
      const parallelGroups = [];
      list.forEach((item) => {
        const currentGroup = parallelGroups[parallelGroups.length - 1];
        if (!currentGroup || item.startMinutes >= currentGroup.endMinutes) {
          parallelGroups.push({
            startMinutes: item.startMinutes,
            endMinutes: item.startMinutes + item.duration,
            items: [item],
          });
        } else {
          currentGroup.endMinutes = Math.max(currentGroup.endMinutes, item.startMinutes + item.duration);
          currentGroup.items.push(item);
        }
      });

      parallelGroups.forEach((parallelGroup) => {
        const layoutStartMinutes = parallelGroup.startMinutes;
        const orderKey = `${dayKey}|${formatTime(Math.floor(layoutStartMinutes / 15) * 15)}`;
        const orderedItems = parallelGroup.items.slice().sort((left, right) => {
          const leftOrder = Number(left.manualOrder);
          const rightOrder = Number(right.manualOrder);
          if (left.manualOrderKey === orderKey && right.manualOrderKey === orderKey
            && Number.isFinite(leftOrder) && Number.isFinite(rightOrder)) {
            return leftOrder - rightOrder;
          }
          return left.startMinutes - right.startMinutes;
        });
        const laneLayout = layoutScheduleLanes(orderedItems);
        laneLayout.items.forEach((item) => {
          const startSlotIndex = Math.floor((layoutStartMinutes - scheduleStartMinutes) / 15);
          if (startSlotIndex < 0 || startSlotIndex >= grid.length) {
            return;
          }

          const rowSpan = Math.max(1, Math.ceil((Math.max(item.startMinutes, layoutStartMinutes) + item.duration - layoutStartMinutes) / 15));
          const dayCell = grid[startSlotIndex]?.[item.dayKey];
          if (!dayCell) {
            return;
          }

          const groups = Array.isArray(item.group) ? item.group.filter(Boolean) : (item.group ? [String(item.group)] : []);
          const groupInfo = groups.join(', ');
          const details = [item.type, item.specjalnosc, item.room, item.lecturer].filter(Boolean).join(' • ');

          dayCell.items.push({
            courseId: item.courseId ?? item.sourceId ?? item.id ?? item.zajecia_id,
            planEntryId: item.planEntryId,
            day: item.day ?? item.day_of_week ?? dayLabels[item.dayKey] ?? item.dayKey,
            startTime: formatTime(item.startMinutes),
            time: `${formatTime(item.startMinutes)} - ${formatTime(item.startMinutes + item.duration)}`,
            semester: item.semester ?? item.semesters ?? item.semestr,
            studyMode: item.studyMode ?? item.tryb_studiow,
            specialization: item.specialization ?? item.specjalnosc,
            overrideCopyId: item.overrideCopyId,
            manualOrderKey: item.manualOrderKey,
            manualOrder: item.manualOrder,
            manualLane: item.manualLane,
            sourceStart: formatTime(item.startMinutes),
            comment: item.comment,
            widthWeight: item.widthWeight,
            name: item.name || 'Zajęcia',
            fullName: item.fullName || item.name,
            type: item.type,
            specjalnosc: item.specjalnosc,
            room: item.room,
            roomId: item.roomId,
            lecturer: item.lecturer,
            lecturerId: item.lecturerId ?? item.wykladowca_id
              ?? item.lecturer_id ?? item.idwykladowca,
            details,
            duration: item.duration,
            durationRowSpan: Math.max(1, Math.ceil(item.duration / 15)),
            lane: item.lane,
            rowSpan,
            offsetSlots: Math.max(0, Math.ceil((item.startMinutes - layoutStartMinutes) / 15)),
            start: formatTime(item.startMinutes),
            end: formatTime(item.startMinutes + item.duration),
            group: groupInfo,
            planType: item.planType || 'other',
            data_rozpoczecia: item.data_rozpoczecia,
            data_zakonczenia: item.data_zakonczenia,
            tydzien_od: item.tydzien_od,
            tydzien_do: item.tydzien_do,
            cykl_tygodniowy: item.cykl_tygodniowy,
            isDayOverrideCopy: item.isDayOverrideCopy,
            overrideSourceDay: item.overrideSourceDay,
            overrideDate: item.overrideDate,
          });
          dayCell.laneCount = Math.max(dayCell.laneCount || 1, laneLayout.laneCount);
          dayCell.rowSpan = Math.max(dayCell.rowSpan || 1, rowSpan);

          for (let i = 1; i < rowSpan; i += 1) {
            const nextSlotIndex = startSlotIndex + i;
            if (nextSlotIndex < grid.length) { grid[nextSlotIndex][item.dayKey].covered = true; }
          }
        });
      });
    });

    return grid;
  })();

  const isAnyPlanLoaded = allPlanKeys.length > 0;
  const selectedPlanLabel = (() => {
    if (selectedPlanKey && selectedPlanKey !== '__all__') {
      return getPlanVariantLabel(selectedPlanKey);
    }

    if (selectedSemesterFilter && selectedSemesterFilter !== 'all') {
      const [semesterValue, specializationValue] = String(selectedSemesterFilter).split('|');
      const semesterLabel = semesterValue ? `Semestr ${semesterValue}` : 'Semestr';
      const specializationLabel = specializationValue && specializationValue !== 'all' && specializationValue !== 'Ogólne'
        ? ` / ${specializationValue}`
        : '';
      return `${semesterLabel}${specializationLabel}`;
    }

    return 'Wszystkie pasujące warianty';
  })();

  const planSubtitle = (() => {
    const season = getSemesterSeasonLabel(semesterForHeader);
    const parts = [
      season ? `semestr ${season}` : '',
      getCurrentAcademicYearLabel(),
    ].filter(Boolean);
    if (user?.login) {
      parts.push(`${isPlanner ? 'Planista' : 'Użytkownik'}: ${user.login}`);
    }
    return parts.join(' • ');
  })();

  return (
    <div className={`student-plan-page${isEditing ? ' student-plan-page--editing' : ''}`}>
      <div className="student-plan-card">
        <div className="plan-header">
          <div>
            <div className="plan-label">📋 Plan zajęć</div>
            <h1>{getHeaderText(semesterForHeader, headerSpecializationAbbrev)}</h1>
            <p className="plan-subtitle">
              {planSubtitle}
            </p>
          </div>
          {/* Removed the tabs container as the filtering is now done via selects */}
        </div>
        {isPlanner && isAnyPlanLoaded && hasPlanLoaded && (
          <PlanReviewPanel variants={reviewVariants} />
        )}
        {isAnyPlanLoaded && hasPlanLoaded && effectiveStats && (
          <div className="stats-container" style={{ marginTop: '1rem' }}>
            <h4>Wyniki optymalizacji:</h4>
            {getOptimizationStatusLabel(effectiveStats.optimization?.status) && (
              <p><strong>Status planu:</strong> {getOptimizationStatusLabel(
                effectiveStats.optimization.status
              )}</p>
            )}
            {totalCourseCount > 0 && (
              <p>Zajęcia zaplanowane: {scheduledCourseCount}/{totalCourseCount}
                {' '}({unscheduledCourseCount} niezaplanowane)</p>
            )}
            {(effectiveStats.hard?.total || 0) > 0 && (
              <p>Spełnione ograniczenia twarde: {effectiveStats.hardOkPct ?? 100}%
                {' '}({effectiveStats.hard?.ok || 0}/{effectiveStats.hard?.total || 0})</p>
            )}
            <p>Spełnione ograniczenia miękkie: {effectiveStats.softOkPct}% ({effectiveStats.soft?.ok || 0}/{effectiveStats.soft?.total || 0})</p>
            <p>Spełnione preferencje: {effectiveStats.preferredOkPct}% ({effectiveStats.prefs?.ok || 0}/{effectiveStats.prefs?.total || 0})</p>
            {objectiveSummary ? (
              <p><strong>{objectiveSummary.label}:</strong>{' '}
                {objectiveSummary.value.toFixed(2)}</p>
            ) : (
              <p><strong>Ogólny wynik funkcji celu CP-SAT:</strong> brak surowej wartości w raporcie.</p>
            )}
            {effectiveStats.optimization?.objectiveValue != null && (
              <button
                type="button"
                className="objective-breakdown-button"
                onClick={() => setShowObjectiveBreakdown(true)}
              >
                Zestawienie kar i premii
              </button>
            )}
            {effectiveStats.optimization?.unscheduledPenalty != null && (
              <p>Kara za niezaplanowane zajęcia: {Number(effectiveStats.optimization.unscheduledPenalty).toFixed(2)}
                {' '}({effectiveStats.optimization.unscheduledLessons} zajęć)</p>
            )}
            {effectiveStats.studentConflicts != null && (
              <p>Konflikty w planie studentów: {effectiveStats.studentConflicts.count}</p>
            )}
            {effectiveStats.generationTimeMs != null && (
              <p>Czas generowania: <strong>{(effectiveStats.generationTimeMs / 1000).toFixed(2)} s</strong></p>
            )}
          </div>
        )}
        {showObjectiveBreakdown && effectiveStats?.optimization?.objectiveValue != null && (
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
              <p>{effectiveStats.optimization.objectiveValueSource
                === 'joint-selection-plan-evaluation-including-unscheduled-penalty'
                ? 'Rozbicie obejmuje unikalne zajęcia wszystkich wybranych opcji w semestrze.'
                : effectiveStats.optimization.objectiveValueSource
                  === 'selected-variant-objective-aggregation-including-unscheduled-penalty'
                  ? 'Rozbicie sumuje wyniki dostępne dla wybranych wariantów.'
                  : 'Rozbicie dotyczy wybranego wariantu.'}
                {' '}Wartości dodatnie są karami, a ujemne oznaczają premie.</p>
              {effectiveStats.optimization.objectiveBreakdown ? (
                <dl>
                  {objectiveBreakdownLabels.map(([key, label]) => (
                    <div className={key === 'total' ? 'objective-breakdown-total' : ''} key={key}>
                      <dt>{label}</dt>
                      <dd>{Number(effectiveStats.optimization.objectiveBreakdown[key] || 0).toLocaleString('pl-PL', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                        <small className="objective-breakdown-detail">
                          {describeObjectiveBreakdownDetail(
                            key,
                            effectiveStats.optimization.objectiveBreakdownDetails?.[key]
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

        {/* Removed statsForSelectedKey as effectiveStats now handles combined stats */}

        <div className="plan-filters" style={{ display: 'flex', gap: '1rem', marginTop: '1rem', alignItems: 'center', flexWrap: 'wrap', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
            <div className="plan-select">
                <label>
                    Semestr
                    <select
                      value={manualPlanId
                        ? manualPlanKey.split('|')[0]
                        : visibleSemesterOptions.includes(selectedSemesterFilter) ? selectedSemesterFilter : visibleSemesterOptions[0] || '1'}
                      disabled={manualPlanSwitching}
                      onChange={(e) => {
                        const semester = e.target.value;
                        void handleSemesterSelection(semester);
                      }}
                    >
                        {visibleSemesterOptions.map((s) => (
                            <option key={s} value={s}>
                                {getSemesterOptionLabel(s)}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            {specializationOptions.length > 0 && (
                <div className="plan-select">
                    <label htmlFor="spec-filter-planist">{selectedSemesterFilter.split('|')[0] === '1' ? 'Kierunek' : 'Specjalność'}</label>
                    <select
                        id="spec-filter-planist"
                        value={manualPlanId && ['1', '5', '6', '8'].includes(manualPlanKey.split('|')[0])
                          ? manualPlanKey.split('|')[1] || 'INF'
                          : selectedSpecializationFilter}
                        disabled={manualPlanSwitching}
                        onChange={(e) => {
                          const value = e.target.value;
                          const [manualSemester] = manualPlanKey.split('|');
                          if (manualPlanId && manualSemester === '1') {
                            void openManualPlanVariant('1', value);
                            return;
                          }
                          if (manualPlanId && ['5', '6', '8'].includes(manualSemester)) {
                            void openManualPlanVariant(manualSemester, value);
                            return;
                          }
                          setSelectedSpecializationFilter(value);
                          if (typeof window !== 'undefined') {
                            window.sessionStorage.setItem('planist:lastSpecializationLabel', value);
                          }
                          setSelectedPlanKey('__all__');
                          setSelectedGroup('all');
                          setSelectedLecturerFilter('all');
                          setSelectedRoomFilter('all');
                        }}
                    >
                        {specializationOptions.map(spec => (
                            <option key={spec} value={spec}>
                                {spec === 'all' ? 'Wszystkie' : spec}
                            </option>
                        ))}
                    </select>
                </div>
            )}
            <div className="plan-select">
                <label>
                    Tryb studiów
                    <select value={studyModeOptions.includes(selectedStudyModeFilter) ? selectedStudyModeFilter : studyModeOptions[0]} onChange={(e) => {
                      const value = e.target.value;
                      setSelectedStudyModeFilter(value);
                      if (typeof window !== 'undefined') {
                        window.sessionStorage.setItem('planist:lastStudyModeLabel', value);
                      }
                      setSelectedPlanKey('__all__');
                      setSelectedGroup('all');
                      setSelectedLecturerFilter('all');
                      setSelectedRoomFilter('all');
                    }}>
                        {studyModeOptions.map(m => (
                            <option key={m} value={m}>{m}</option>
                        ))}
                    </select>
                </label>
            </div>
            {allPlanKeys.length > 1 && (
              <div className="plan-select">
                <label>
                  Wariant planu
                  <select value={selectedPlanKey || '__all__'} onChange={(e) => {
                    setSelectedPlanKey(e.target.value);
                    setSelectedGroup('all');
                    setSelectedLecturerFilter('all');
                    setSelectedRoomFilter('all');
                  }}>
                    {planSelectionOptions.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {groups.length > 1 && (
              <div className="plan-select">
                <label>
                  Grupa
                  <select
                    key={`${selectedSemesterFilter}|${selectedSpecializationFilter}|${selectedStudyModeFilter}|${selectedPlanKey}`}
                    value={activeGroupFilter}
                    onChange={(e) => setSelectedGroup(e.target.value)}
                  >
                    {groups.map(g => (
                      <option key={g} value={g}>{g === 'all' ? 'Wszystkie grupy' : `Grupa ${g}`}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {lecturerFilterOptions.length > 1 && (
              <div className="plan-select">
                <label htmlFor="plan-lecturer-filter">Wykładowca</label>
                <select
                  id="plan-lecturer-filter"
                  value={activeLecturerFilter}
                  onChange={(event) => setSelectedLecturerFilter(event.target.value)}
                >
                  {lecturerFilterOptions.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            )}
            {roomFilterOptions.length > 1 && (
              <div className="plan-select">
                <label htmlFor="plan-room-filter">Sala</label>
                <select
                  id="plan-room-filter"
                  value={activeRoomFilter}
                  onChange={(event) => setSelectedRoomFilter(event.target.value)}
                >
                  {roomFilterOptions.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
            )}
            {isPlanner && isAnyPlanLoaded && hasPlanLoaded && (
              <form
                className="form-row"
                onSubmit={handleSaveDayOverride}
                style={{ alignItems: 'end', gap: '0.75rem', display: 'flex', flexWrap: 'wrap' }}
              >
                <label>
                  Data dnia specjalnego
                  <input
                    type="date"
                    value={dayOverrideDate}
                    onChange={(event) => setDayOverrideDate(event.target.value)}
                    required
                  />
                </label>
                <label>
                  Skopiuj zajęcia z dnia
                  <select value={dayOverrideSource} onChange={(event) => setDayOverrideSource(event.target.value)}>
                    {Object.entries(scheduleDayNames).map(([day, label]) => (
                      <option key={day} value={day}>{label}</option>
                    ))}
                  </select>
                </label>
                <button type="submit" disabled={!dayOverrideDate || !dayOverridePlanKey}>
                  Dodaj dzień specjalny
                </button>
              </form>
            )}
            {currentDayOverrides.length > 0 && (
              <ul className="day-override-list">
                {currentDayOverrides.map((override) => (
                  <li key={override.id}>
                    {formatOverrideDate(override.date)} — plan z dnia {scheduleDayNames[override.sourceDay] || override.sourceDay}
                    <button type="button" onClick={() => void handleDeleteDayOverride(override)}>
                      Usuń dzień specjalny
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {dayOverrideStatus && <p className="plan-edit-status" role="status">{dayOverrideStatus}</p>}
        </div>

        {planSwitchStatus && <p className="plan-edit-status" role="status">{planSwitchStatus}</p>}

        {isAnyPlanLoaded && hasPlanLoaded && isEditing && (
          <>
            {manualPlanId && (
              <p className="plan-edit-status">
                Przeciągnij bloczek na inny bloczek w tej samej grupie, aby zmienić kolejność.
              </p>
            )}
            {editStatus && <p className="plan-edit-status" role="status">{editStatus}</p>}
            {moveSuggestions && !manualPlanId && (
              <div className="plan-move-suggestions" role="group" aria-label="Proponowane wolne terminy">
                <span>{moveSuggestions.options.length ? 'Wolne terminy:' : 'Nie znaleziono wolnego terminu w widocznym zakresie.'}</span>
                {moveSuggestions.action === 'relocate' && (
                  <small>
                    {moveSuggestions.relocation.movingEntry.name || 'Przenoszone zajęcia'} trafią na {moveSuggestions.relocation.targetDay} {moveSuggestions.relocation.targetStartTime};
                    wybierz poniżej nowy termin dla {moveSuggestions.relocation.blocker.name || 'blokujących zajęć'}.
                  </small>
                )}
                {moveSuggestions.action === 'relocate' && (
                  <button
                    type="button"
                    disabled={moveSaving}
                    onClick={() => handleAtomicRelocation(
                      moveSuggestions.relocation,
                      null,
                      { randomizeBlocker: true }
                    )}
                  >
                    Umieść losowo w zgłoszonej dostępności
                  </button>
                )}
                {moveSuggestions.options.map(({ dayKey, startTime }) => (
                  <button
                    type="button"
                    key={`${dayKey}-${startTime}`}
                    disabled={moveSaving}
                    onClick={() => {
                      if (moveSuggestions.action === 'copy') {
                        handlePasteEntry(moveSuggestions.entry, dayLabels[dayKey], startTime);
                      } else if (moveSuggestions.action === 'relocate') {
                        handleAtomicRelocation(moveSuggestions.relocation, { dayKey, startTime });
                      } else {
                        handleMoveEntry(moveSuggestions.entry, dayKey, startTime);
                      }
                    }}
                  >
                    {dayLabels[dayKey]}, {startTime}
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {unscheduledForSelectedKey.length > 0 && (
          <div className="error-message" style={{ marginTop: '1rem', padding: '1rem' }}>
            <strong>Nie udało się zaplanować {unscheduledForSelectedKey.length} zajęć.</strong>
            <p style={{ margin: '0.5rem 0 0' }}>
              Przyczyny niezaplanowania:
            </p>
            <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem' }}>
              {unscheduledForSelectedKey.map((item, index) => (
                <li key={`${item.id || item.name}-${index}`}>
                  {item.name || 'Zajęcia'}{item.lecturer ? ` — ${item.lecturer}` : ''}
                  {item.reasons?.length > 0 ? (
                    <ul>
                      {item.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                    </ul>
                  ) : (
                    <p style={{ margin: '0.25rem 0 0' }}>
                      Brak szczegółowej diagnozy. Sprawdź dostępność prowadzącego, salę oraz zakres godzin planowania.
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {isEditing && editingPlanId && manualCatalogLoaded && !manualCatalogLoading && (
          <form className="manual-entry-form" onSubmit={handleAddManualEntry}>
            <div className="manual-entry-form-heading">
              <div>
                <strong>{manualPlanId ? 'Plan ręczny · dodaj zajęcia' : 'Edycja wygenerowanego planu · uzupełnij braki'}</strong>
                <span>{manualPlanId
                  ? 'Ułóż plan od pustej siatki, bez uruchamiania generatora.'
                  : 'Wybierz niezaplanowane zajęcia z katalogu i uzupełnij ich termin.'}</span>
              </div>
              <span>{manualCatalogLoading ? 'Ładowanie katalogu...' : `${manualAddableCourses.length} dostępnych pozycji`}</span>
            </div>
            <label>
              Wykładowca — podgląd godzin
              <select
                value={manualLecturerId}
                onChange={(event) => {
                  setManualLecturerId(event.target.value);
                  setManualLecturerSchedule([]);
                  setManualLecturerAvailability({});
                  setManualLecturerInsightError('');
                  setManualLecturerInsightLoading(Boolean(event.target.value));
                }}
                disabled={manualCatalogLoading || manualLecturerOptions.length === 0}
              >
                <option value="">{manualLecturerOptions.length ? 'Wybierz wykładowcę' : 'Brak wykładowców dla tego semestru'}</option>
                {manualLecturerOptions.map((option) => (
                  <option key={option.value} value={String(option.value)}>{option.label}</option>
                ))}
              </select>
            </label>
            <div className="manual-lecturer-legend" aria-live="polite">
              <span><i className="manual-lecturer-legend__swatch manual-lecturer-legend__swatch--booked" /> Zajęcia w innych planach</span>
              <span><i className="manual-lecturer-legend__swatch manual-lecturer-legend__swatch--proposed" /> Zgłoszona dostępność</span>
              {manualLecturerInsightLoading && <span role="status">Pobieranie godzin...</span>}
              {manualLecturerInsightError && <span className="error-message" role="alert">{manualLecturerInsightError}</span>}
            </div>
            <label>
              {manualPlanId ? 'Zajęcia' : 'Niezaplanowane zajęcia'}
              <select value={manualCourseId} onChange={(event) => {
                const course = manualCourses.find((item) => String(item.courseId) === event.target.value);
                setManualCourseId(event.target.value);
                if (course) {
                  setManualDuration(Number(course.duration) || 60);
                }
              }} required disabled={manualCatalogLoading || manualAddableCourses.length === 0}>
                <option value="">{manualPlanId ? 'Wybierz zajęcia z katalogu' : 'Wybierz niezaplanowane zajęcia'}</option>
                {manualAddableCourses.map((course) => (
                    <option key={course.courseId} value={course.courseId}>
                      {course.specialization || (['1', '5', '6', '8'].includes(catalogPlanKey.split('|')[0]) ? 'Wspólne' : '')
                        ? `${course.specialization || 'Wspólne'} · `
                        : ''}
                      {course.name} · {course.type || 'Zajęcia'} · {course.duration} min{course.lecturer ? ` · ${course.lecturer}` : ''}
                    </option>
                ))}
              </select>
            </label>
            <label>
              Dzień
              <select value={manualDayKey} onChange={(event) => {
                setManualDayKey(event.target.value);
                setManualAdjacentEntryId('');
              }}>
                {moveDayOptions.map((dayKey) => <option key={dayKey} value={dayKey}>{dayLabels[dayKey]}</option>)}
              </select>
            </label>
            <label>
              Godzina rozpoczęcia
              <select value={manualStartTime} onChange={(event) => setManualStartTime(event.target.value)}>
                {Array.from({ length: 56 }, (_, index) => 8 * 60 + index * 15)
                  .filter((minutes) => minutes < 21 * 60 && minutes + Number(manualDuration) <= 22 * 60)
                  .map((minutes) => {
                    const time = formatTime(minutes);
                    return <option key={time} value={time}>{time}</option>;
                  })}
              </select>
            </label>
            <label>
              Czas trwania
              <select value={manualDuration} onChange={(event) => setManualDuration(Number(event.target.value))}>
                {[...new Set([Number(manualDuration), 45, 60, 75, 90, 105, 120, 150, 180])]
                  .sort((left, right) => left - right)
                  .map((duration) => <option key={duration} value={duration}>{duration} min</option>)}
              </select>
            </label>
            <label>
              Umieść nierównolegle obok zajęć
              <select
                value={manualAdjacentEntryId}
                onChange={(event) => setManualAdjacentEntryId(event.target.value)}
              >
                <option value="">Bez wskazanego sąsiada</option>
                {planWithCopies
                  .filter((entry) => (
                    entry.planEntryId != null
                    && normalizePlanDay(entry.day) === normalizePlanDay(dayLabels[manualDayKey])
                  ))
                  .sort((left, right) => {
                    const leftRange = getPlanTimeRange(left.time);
                    const rightRange = getPlanTimeRange(right.time);
                    return (leftRange.start ?? 0) - (rightRange.start ?? 0);
                  })
                  .map((entry) => (
                    <option key={entry.planEntryId} value={String(entry.planEntryId)}>
                      {entry.time} · {entry.fullName || entry.name || 'Zajęcia'}
                    </option>
                  ))}
              </select>
            </label>
            {manualAdjacentEntryId && (
              <label>
                Położenie względem sąsiada
                <select value={manualAdjacentSide} onChange={(event) => setManualAdjacentSide(event.target.value)}>
                  <option value="before">Przed zajęciami</option>
                  <option value="after">Po zajęciach</option>
                </select>
              </label>
            )}
            <label>
              Sala
              <select value={manualRoomId} onChange={(event) => setManualRoomId(event.target.value)}>
                <option value="">Bez przypisanej sali</option>
                {manualRooms.map((room) => <option key={room.value} value={room.value}>{room.label}</option>)}
              </select>
            </label>
            <button type="submit" disabled={manualEntrySaving || manualCatalogLoading || !manualCourseId}>
              {manualEntrySaving ? 'Dodawanie...' : 'Dodaj do planu'}
            </button>
            {manualEntryStatus && <p className="plan-edit-status" role="status">{manualEntryStatus}</p>}
          </form>
        )}

        {isEditing && editingPlanId && manualCatalogLoaded && !manualCatalogLoading && (
          <>
            {(manuallyAddedCourseIds.length > 0 || planWithCopies.some((entry) => entry.manuallyAdded)) && (
              <section className="stats-container" aria-label="Zajęcia niezaplanowane przez generator dodane ręcznie">
                <h4>Zajęcia niezaplanowane przez generator — zaplanowane ręcznie</h4>
                <ul className="groups-list">
                  {planWithCopies.filter((entry) => entry.manuallyAdded
                    || manuallyAddedCourseIds.includes(`${editingPlanId}|${Number(entry.sourceId ?? entry.courseId)}`))
                    .map((entry) => (
                      <li key={`${entry.planEntryId ?? entry.courseId}-${entry.day}-${entry.time}`} className="group-item">
                        <label><input type="checkbox" checked readOnly /> <strong>{entry.name || 'Zajęcia'}</strong></label>
                        <span>{entry.day}, {entry.time}</span>
                      </li>
                    ))}
                </ul>
              </section>
            )}
            <details className="stats-container collapsible-plan-stats">
              <summary>{manualPlanId ? 'Ocena planu ręcznego' : 'Walidacja planu'}</summary>
              <div className="manual-plan-hours-content">
                <p>
                  Spełnienie ograniczeń twardych: {manualPlanMetrics.hardOkPct}%
                  {' '}({manualPlanMetrics.hard.ok}/{manualPlanMetrics.hard.total} zajęć)
                </p>
                <p>Spełnienie ograniczeń miękkich: {manualPlanMetrics.softOkPct}%</p>
                <small>Ograniczenia twarde oceniają pokrycie wymaganych zajęć; miękkie oceniają wczesne godziny i okienka.</small>
              </div>
            </details>
            {manualPlanHours && (
              <details className="stats-container collapsible-plan-stats manual-plan-hours-details">
                <summary>Realizacja godzin w semestrze zimowym</summary>
                <div className="manual-plan-hours-content">
                  <p>
                    {manualPlanHours.fulfilledPercent == null
                      ? 'Brak danych o wymaganym wymiarze godzin w katalogu zajęć.'
                      : `Zaplanowano ${manualPlanHours.actualScheduledHours} z ${manualPlanHours.requiredHours} wymaganych godzin (${manualPlanHours.fulfilledPercent}%).`}
                  </p>
                  <div className="admin-table-wrapper manual-plan-hours-table-wrapper">
                    <table className="admin-table manual-plan-hours-table">
                      <thead>
                        <tr>
                          <th scope="col">Przedmiot</th>
                          <th scope="col">Wykłady wymagane</th>
                          <th scope="col">Zajęcia praktyczne wymagane</th>
                          <th scope="col">Wymagane łącznie</th>
                          <th scope="col">Wykłady zaplanowane</th>
                          <th scope="col">Zajęcia praktyczne zaplanowane</th>
                          <th scope="col">Łącznie zaplanowane</th>
                          <th scope="col">Brakujące godziny</th>
                          <th scope="col">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {manualPlanHours.subjects.map((subject) => {
                          const missingHours = subject.requiredHours == null
                            ? null
                            : Math.max(0, subject.requiredHours - subject.actualScheduledHours);
                          const excessHours = subject.requiredHours == null
                            ? null
                            : Math.max(0, subject.actualScheduledHours - subject.requiredHours);
                          const formatHours = (hours) => Number.isInteger(hours) ? hours : hours.toFixed(2);
                          return (
                            <tr
                              key={subject.subjectId}
                              className={subject.requiredHours == null
                                ? 'manual-plan-hours-row--unknown'
                                : missingHours > 0
                                  ? 'manual-plan-hours-row--missing'
                                  : excessHours > 0
                                    ? 'manual-plan-hours-row--excess'
                                    : 'manual-plan-hours-row--complete'}
                            >
                              <th scope="row">{subject.name}</th>
                              <td>{formatHours(subject.lectureHours)}</td>
                              <td>{formatHours(subject.otherHours)}</td>
                              <td>{formatHours(subject.requiredHours)}</td>
                              <td>{formatHours(subject.plannedLectureHours)}</td>
                              <td>{formatHours(subject.plannedOtherHours)}</td>
                              <td>{formatHours(subject.actualScheduledHours)}</td>
                              <td>{missingHours == null ? '—' : formatHours(missingHours)}</td>
                              <td>
                                {subject.requiredHours == null
                                  ? 'Nie podano wymaganego wymiaru'
                                  : missingHours > 0
                                    ? 'Brakuje godzin'
                                    : excessHours > 0
                                      ? `Przekroczono o ${formatHours(excessHours)} godz.`
                                      : 'Wymiar spełniony'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <small>Liczone są rzeczywiste wystąpienia od 5.10.2026 do 3.02.2027, z uwzględnieniem rytmu tygodniowego, dat zajęć, świąt ustawowych i przerwy świąteczno-noworocznej 24.12–6.01. Wymiar przeliczany jest na godziny dydaktyczne po 45 minut (np. 60 minut = 1,33 godz., 90 minut = 2 godz.).</small>
                </div>
              </details>
            )}
          </>
        )}

        {!isAnyPlanLoaded || !hasPlanLoaded ? (
          <div className="empty-state">
            <p>Brak planu - Utwórz nowy plan poprzez generowanie lub ręczne ułożenie</p>
          </div>
        ) : (
          <>
            {scheduleAvailabilityErrors.length > 0 && (
              <p className="error-message" role="alert">
                Nie udało się pobrać dostępności: {scheduleAvailabilityErrors.slice(0, 3).join(' ')}
              </p>
            )}
            <ScheduleGrid schedule={schedule} studyMode={currentStudyMode} columnWidths={columnWidthsForGrid} activeDays={activeDaysForGrid} isEditing={isEditing} isManualPlan={Boolean(manualPlanId)} conflictingEntryKeys={conflictingEntryKeys} conflicts={activeConflictCheck?.conflicts || []} availableSuggestions={isEditing ? activeConflictSuggestions : []} availableSlotDuration={activeConflictDuration} selectedLecturerId={scheduleSelectedLecturerId} lecturerAvailability={manualLecturerAvailability} lecturerAvailabilityById={scheduleLecturerAvailabilityById} availabilityScope={availabilityScope} onApplyAvailableSuggestion={(suggestion) => {
          if (activeConflictResolution) {
            handleApplyConflictResolution(activeConflictResolution, suggestion);
          }
        }} onOpenConflictResolution={handleOpenConflictResolution} lecturerHighlights={manualLecturerHighlights} onRemoveManualEntry={handleRemoveManualEntry} clipboardEntry={clipboardEntry} onMoveEntry={handleMoveEntry} onReorderEntries={handleReorderEntries} onCopyEntry={handleCopyEntry} onPasteEntry={handlePasteEntry} onEditComment={(entry) => {
          const lecturerName = normalizeLecturerName(entry.lecturer);
          const currentLecturer = lecturerOptions.find((option) => String(option.value) === String(entry.lecturerId ?? entry.wykladowca_id))
            || lecturerOptions.find((option) => normalizeLecturerName(option.label) === lecturerName
              || normalizeLecturerName(`${option.imie} ${option.nazwisko}`) === lecturerName);
          const lecturerId = currentLecturer ? String(currentLecturer.value) : '';
          const group = Array.isArray(entry.group) ? entry.group.join(', ') : String(entry.group || '');
          setCommentEditor({
            ...entry,
            planKey: selectedPlanKey === '__all__' ? null : selectedPlanKey,
            originalComment: planComments[entry.planEntryId ?? entry.courseId] ?? entry.comment ?? '',
            comment: planComments[entry.planEntryId ?? entry.courseId] ?? entry.comment ?? '',
            originalType: getEditableClassType(entry.type),
            lecturerId,
            originalLecturerId: lecturerId,
            group,
            originalGroup: group,
            roomId: entry.roomId != null ? String(entry.roomId) : '',
            originalRoomId: entry.roomId ?? null,
            originalRoom: entry.room ?? '',
          });
        }} />
          </>
        )}
        {commentEditor && (
          <div className="plan-comment-backdrop" role="presentation" onMouseDown={(event) => {
            if (event.target === event.currentTarget && !commentSaving) setCommentEditor(null);
          }}>
            <form className="plan-comment-dialog" role="dialog" aria-modal="true" aria-labelledby="plan-comment-title" onSubmit={handleSaveComment}>
              <h2 id="plan-comment-title">Edycja zajęć</h2>
              <p>{commentEditor.name}</p>
              <label htmlFor="plan-type-input">Typ zajęć</label>
              <select
                id="plan-type-input"
                className="plan-comment-type-select"
                value={commentEditor.type}
                disabled
                aria-readonly="true"
                title="Typ zajęć jest stały i nie można go zmienić."
              >
                {editableClassTypes.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
              <label htmlFor="plan-room-input">Sala</label>
              <select
                id="plan-room-input"
                className="plan-comment-type-select"
                value={String(commentEditor.roomId ?? '')}
                onChange={(event) => setCommentEditor((current) => ({ ...current, roomId: event.target.value }))}
              >
                <option value="">Brak przypisanej sali</option>
                {(manualRooms || []).map((room) => (
                  <option key={room.value} value={String(room.value)}>{room.label}</option>
                ))}
              </select>
              <label htmlFor="plan-lecturer-input">Prowadzący</label>
              <select
                id="plan-lecturer-input"
                className="plan-comment-type-select"
                value={commentEditor.lecturerId}
                onChange={(event) => {
                  const lecturerId = event.target.value;
                  setCommentEditor((current) => ({ ...current, lecturerId }));
                  setManualLecturerId(lecturerId);
                  setManualLecturerSchedule([]);
                  setManualLecturerAvailability({});
                  setManualLecturerInsightError('');
                  setManualLecturerInsightLoading(Boolean(lecturerId));
                }}
              >
                <option value="">Wybierz prowadzącego</option>
                {manualLecturerOptions.map((option) => (
                  <option key={option.value} value={String(option.value)}>{option.label}</option>
                ))}
              </select>
              <label htmlFor="plan-group-input">Numer grupy</label>
              <input
                id="plan-group-input"
                className="plan-comment-type-select"
                type="text"
                maxLength={100}
                value={commentEditor.group}
                onChange={(event) => setCommentEditor((current) => ({ ...current, group: event.target.value }))}
                placeholder="Np. 2"
              />
              <label htmlFor="plan-move-day">Dzień</label>
              <select
                id="plan-move-day"
                className="plan-comment-type-select"
                value={commentEditor.targetDayKey}
                onChange={(event) => setCommentEditor((current) => ({ ...current, targetDayKey: event.target.value }))}
              >
                {moveDayOptions.map((dayKey) => <option key={dayKey} value={dayKey}>{dayLabels[dayKey]}</option>)}
              </select>
              <label htmlFor="plan-move-time">Godzina rozpoczęcia</label>
              <select
                id="plan-move-time"
                className="plan-comment-type-select"
                value={commentEditor.targetStartTime}
                onChange={(event) => setCommentEditor((current) => ({ ...current, targetStartTime: event.target.value }))}
              >
                {Array.from({ length: 64 }, (_, index) => 8 * 60 + index * 15)
                  .filter((minutes) => minutes + (Number(commentEditor.duration) || 90) <= 24 * 60)
                  .map((minutes) => {
                    const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
                    return <option key={time} value={time}>{time}</option>;
                  })}
              </select>
              <label htmlFor="plan-comment-input">Komentarz</label>
              <textarea
                id="plan-comment-input"
                rows={4}
                maxLength={500}
                value={commentEditor.comment}
                onChange={(event) => setCommentEditor((current) => ({ ...current, comment: event.target.value }))}
                placeholder="Np. co 2 tygodnie"
              />
              <div className="plan-comment-dialog-footer">
                <span>{commentEditor.comment.length}/500</span>
                <button type="button" onClick={() => setCommentEditor(null)} disabled={commentSaving}>Anuluj</button>
                <button type="button" onClick={handleMoveFromEditor} disabled={commentSaving || moveSaving}>
                  {moveSaving ? 'Przenoszenie...' : 'Przenieś'}
                </button>
                <button type="submit" disabled={commentSaving}>{commentSaving ? 'Zapisywanie...' : 'Zapisz'}</button>
              </div>
              {commentStatus && <p className="error-message" role="alert">{commentStatus}</p>}
            </form>
          </div>
        )}
        {activeConflictResolution && (
          <div
            className="conflict-resolution-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget && !crossPlanSaving) {
                setActiveConflictResolution(null);
                setShowCrossPlanSwap(false);
              }
            }}
          >
            <section
              className="conflict-resolution-dialog"
              role="dialog"
              aria-modal="false"
              aria-labelledby="conflict-resolution-title"
              aria-describedby="conflict-resolution-description"
              style={{ transform: `translate(${conflictDialogOffset.x}px, ${conflictDialogOffset.y}px)` }}
            >
              <header
                className="conflict-resolution-dialog__header"
                style={{ cursor: 'move', touchAction: 'none', userSelect: 'none' }}
                onPointerDown={handleConflictDialogDragStart}
                onPointerMove={handleConflictDialogDragMove}
                onPointerUp={handleConflictDialogDragEnd}
                onPointerCancel={handleConflictDialogDragEnd}
              >
                <div>
                  <p className="conflict-resolution-dialog__eyebrow">Rozwiązywanie kolizji</p>
                  <h2 id="conflict-resolution-title">
                    {activeConflictResolution.candidateName
                      || activeConflictResolution.candidateEntry?.fullName
                      || activeConflictResolution.candidateEntry?.name
                      || 'Zajęcia'}
                  </h2>
                </div>
                <button
                  type="button"
                  className="conflict-resolution-dialog__close"
                  aria-label="Zamknij okno rozwiązywania konfliktu"
                  disabled={crossPlanSaving}
                  onClick={() => {
                    setActiveConflictResolution(null);
                    setShowCrossPlanSwap(false);
                  }}
                >
                  ×
                </button>
              </header>
              <div className="conflict-resolution-dialog__body">
                <p id="conflict-resolution-description">
                  {activeConflictResolution.severity === 'warning' ? 'Ostrzeżenie' : 'Kolizja krytyczna'}
                  {' · '}
                  Kolizja: {activeConflictResolution.candidateDay || activeConflictResolution.candidateEntry?.day || activeConflictResolution.day || '—'}
                  {' '}
                  {activeConflictResolution.candidateTime || activeConflictResolution.candidateEntry?.time || activeConflictResolution.time || ''}
                  {' · '}
                  {activeConflictResolution.candidateName
                    || activeConflictResolution.candidateEntry?.fullName
                    || activeConflictResolution.candidateEntry?.name
                    || 'Zajęcia'}
                  {' kolidują z '}
                  {activeConflictResolution.name || 'innymi zajęciami'}
                  {' · '}
                  {activeConflictResolution.day || '—'} {activeConflictResolution.time || ''}
                  {activeConflictResolution.overlap
                    ? ` · wspólny czas: ${activeConflictResolution.overlap}`
                    : ''}
                  {((activeConflictResolution.types || []).length > 0
                    || (activeConflictResolution.resources || []).length > 0)
                    && ` · zasoby: ${(activeConflictResolution.types || [])
                      .map((type) => type.label || type.code)
                      .filter(Boolean)
                      .concat((activeConflictResolution.resources || []).filter((resource) => (
                        !(activeConflictResolution.types || []).some((type) => type.label === resource)
                      )))
                      .join(', ')}`}
                </p>
                <section className="conflict-resolution-dialog__section">
                  <h3>Proponowane wolne terminy</h3>
                  {!isEditing ? (
                    <p>Włącz edycję planu, aby wyświetlić dostępne terminy na siatce.</p>
                  ) : resolvingConflictEntryKey === activeConflictSuggestionKey ? (
                    <p role="status">Wyszukiwanie dostępnych terminów…</p>
                  ) : activeConflictSuggestions.length > 0 ? (
                    <p>Wolne terminy są podświetlone na zielono w planie. Kliknij wybrany termin, aby przenieść zajęcia.</p>
                  ) : (
                    <p>Nie znaleziono terminu wolnego od kolizji z innymi zajęciami.</p>
                  )}
                </section>
                {showCrossPlanSwap && isEditing && (
                  <section className="conflict-resolution-dialog__swap">
                    <div className="conflict-resolution-dialog__swap-copy">
                      <h3>Zamiana z innym planem</h3>
                      <p>Możesz zamienić zajęcia z planem zawierającym blokującą kolizję.</p>
                    </div>
                    {crossPlanOptionsLoading ? (
                      <p role="status">Wyszukiwanie planu i blokujących zajęć…</p>
                    ) : activeConflictPlanOptions.length === 0 ? (
                      <p>Nie znaleziono osobnego planu do zamiany. Skorzystaj z wolnego terminu powyżej.</p>
                    ) : (
                      <div className="conflict-resolution-swap-form">
                        <label htmlFor="conflict-resolution-target-plan">
                          Plan z blokującymi zajęciami
                          <select
                            id="conflict-resolution-target-plan"
                            value={resolvedCrossPlanTargetPlanValue}
                            onChange={(event) => {
                              setCrossPlanTargetPlanValue(event.target.value);
                              setCrossPlanTargetEntryId('');
                              setCrossPlanTargetEntries([]);
                              setCrossPlanStatus('');
                            }}
                          >
                            <option value="">Wybierz plan</option>
                            {activeConflictPlanOptions.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                        {crossPlanTargetPlan && (
                          <>
                            <div className="conflict-resolution-swap-form__entries">
                              <article className="conflict-resolution-swap-form__entry">
                                <h4>Zajęcia z edytowanego planu</h4>
                                <strong>
                                  {crossPlanSourceEntry?.fullName
                                    || crossPlanSourceEntry?.name
                                    || activeConflictResolution.candidateName
                                    || 'Zajęcia'}
                                </strong>
                                <span>
                                  {dayLabels[resolvePlanDayKey(crossPlanSourceEntry?.day
                                    || activeConflictResolution.candidateDay)]
                                    || crossPlanSourceEntry?.day
                                    || activeConflictResolution.candidateDay
                                    || '—'}
                                  {' · '}
                                  {crossPlanSourceEntry?.time
                                    || activeConflictResolution.candidateTime
                                    || '—'}
                                </span>
                                <small>
                                  {crossPlanCurrentPlanId != null
                                    ? `Plan ${crossPlanCurrentPlanId}`
                                    : 'Aktualnie edytowany plan'}
                                  {crossPlanCurrentPlanKey && crossPlanCurrentPlanKey !== '__all__'
                                    ? ` · ${crossPlanCurrentPlanKey}`
                                    : ''}
                                </small>
                              </article>
                              <article className="conflict-resolution-swap-form__entry conflict-resolution-swap-form__entry--blocker">
                                <h4>Zajęcia kolidujące z innego planu</h4>
                                <strong>
                                  {crossPlanTargetInfo.fullName
                                    || crossPlanTargetInfo.name
                                    || 'Zajęcia'}
                                </strong>
                                <span>
                                  {dayLabels[resolvePlanDayKey(crossPlanTargetInfo.day)]
                                    || crossPlanTargetInfo.day
                                    || '—'}
                                  {' · '}
                                  {crossPlanTargetInfo.time || '—'}
                                </span>
                                <small>{crossPlanTargetPlan.label}</small>
                                <button
                                  type="button"
                                  disabled={crossPlanSaving || typeof onNavigateToPlan !== 'function'}
                                  onClick={handleNavigateToConflictPlan}
                                >
                                  Otwórz plan z kolidującymi zajęciami
                                </button>
                              </article>
                            </div>
                            <div className="conflict-resolution-swap-form__row">
                              <label htmlFor="conflict-resolution-target-day">
                                Nowy dzień dla blokujących zajęć
                                <select
                                  id="conflict-resolution-target-day"
                                  value={crossPlanTargetDay}
                                  onChange={(event) => setCrossPlanTargetDay(event.target.value)}
                                >
                                  <option value="">Wybierz dzień</option>
                                  {moveDayOptions.map((dayKey) => (
                                    <option key={dayKey} value={dayLabels[dayKey]}>{dayLabels[dayKey]}</option>
                                  ))}
                                </select>
                              </label>
                              <label htmlFor="conflict-resolution-target-time">
                                Nowa godzina rozpoczęcia
                                <input
                                  id="conflict-resolution-target-time"
                                  type="time"
                                  step="900"
                                  value={crossPlanTargetStartTime}
                                  onChange={(event) => setCrossPlanTargetStartTime(event.target.value)}
                                />
                              </label>
                            </div>
                            <div className="conflict-resolution-swap-form__actions">
                              <button
                                type="button"
                                disabled={crossPlanSaving || crossPlanLoading
                                  || !crossPlanSourceEntry || !crossPlanTargetEntry
                                  || !crossPlanTargetDay || !/^\d{2}:\d{2}$/.test(crossPlanTargetStartTime)}
                                onClick={handleCrossPlanSwap}
                              >
                                {crossPlanSaving ? 'Zamienianie…' : 'Zamień zajęcia między planami'}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    {crossPlanStatus && <p role="status">{crossPlanStatus}</p>}
                  </section>
                )}
                {conflictResolutionMessage && (
                  <p className="conflict-resolution-dialog__message" role="alert">
                    {conflictResolutionMessage}
                  </p>
                )}
              </div>
              <footer className="conflict-resolution-dialog__footer">
                <button
                  type="button"
                  disabled={crossPlanSaving}
                  onClick={() => {
                    setActiveConflictResolution(null);
                    setShowCrossPlanSwap(false);
                  }}
                >
                  Zamknij
                </button>
              </footer>
            </section>
          </div>
        )}
        {manualErrorDialog && (
          <div
            className="plan-comment-backdrop"
            role="presentation"
            onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setManualErrorDialog('');
              setMoveSuggestions(null);
            }
            }}
          >
            <section
              className="plan-comment-dialog manual-plan-error-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="manual-plan-error-title"
              aria-describedby="manual-plan-error-message"
            >
              <h2 id="manual-plan-error-title">
                {manualPlanId ? 'Błąd ręcznego układania planu' : 'Błąd edycji wygenerowanego planu'}
              </h2>
              <p id="manual-plan-error-message">{manualErrorDialog}</p>
              {moveSuggestions && (
                <div className="plan-move-suggestions" role="group" aria-label="Proponowane wolne terminy">
                  <span>{moveSuggestions.options.length
                    ? 'Możliwe inne dni i godziny:'
                    : 'Nie znaleziono wolnego terminu w widocznym zakresie.'}</span>
                  {moveSuggestions.action === 'relocate' && (
                    <small>
                      {moveSuggestions.relocation.movingEntry.name || 'Przenoszone zajęcia'} trafią na {moveSuggestions.relocation.targetDay} {moveSuggestions.relocation.targetStartTime};
                      wybierz poniżej nowy termin dla {moveSuggestions.relocation.blocker.name || 'blokujących zajęć'}.
                    </small>
                  )}
                  {moveSuggestions.action === 'relocate' && (
                    <button
                      type="button"
                      disabled={moveSaving}
                      onClick={() => {
                        const { relocation } = moveSuggestions;
                        setManualErrorDialog('');
                        setMoveSuggestions(null);
                        handleAtomicRelocation(relocation, null, { randomizeBlocker: true });
                      }}
                    >
                      Umieść losowo w zgłoszonej dostępności
                    </button>
                  )}
                  {moveSuggestions.options.map(({ dayKey, startTime }) => (
                    <button
                      type="button"
                      key={`${dayKey}-${startTime}`}
                      disabled={moveSaving}
                      onClick={() => {
                        const { entry, action } = moveSuggestions;
                        setManualErrorDialog('');
                        setMoveSuggestions(null);
                        if (action === 'copy') {
                          handlePasteEntry(entry, dayLabels[dayKey], startTime);
                        } else if (action === 'relocate') {
                          handleAtomicRelocation(moveSuggestions.relocation, { dayKey, startTime });
                        } else {
                          handleMoveEntry(entry, dayKey, startTime);
                        }
                      }}
                    >
                      {dayLabels[dayKey]}, {startTime}
                    </button>
                  ))}
                </div>
              )}
              <div className="plan-comment-dialog-footer">
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    setManualErrorDialog('');
                    setMoveSuggestions(null);
                  }}
                >
                  Zamknij
                </button>
              </div>
            </section>
          </div>
        )}
        <div className="admin-form-actions" style={{ marginTop: '20px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '1rem' }}>
          {isAnyPlanLoaded && hasPlanLoaded && (
            <>
              <button
                type="button"
                onClick={manualPlanId ? handleClearManualPlan : onClear}
                disabled={manualClearSaving || manualPlanSwitching}
                title={manualPlanId ? 'Usuń zajęcia z aktualnego planu ręcznego' : 'Wyczyść aktualnie wyświetlany plan'}
              >
                🗑️ {manualClearSaving ? 'Czyszczenie...' : 'Wyczyść plan'}
              </button>
              {manualPlanId && !isEditing && manualEntryStatus
                && <p className="plan-edit-status" role="status">{manualEntryStatus}</p>}
              {historyPlanId && isEditing && (
                <>
                  <button
                    type="button"
                    className="plan-undo-button"
                    onClick={handleUndoLastChange}
                    disabled={undoCount === 0 || undoSaving || manualEntrySaving || manualClearSaving}
                    title={undoCount > 0 ? 'Cofnij ostatnią zmianę w tym planie' : 'Brak zmian do cofnięcia'}
                  >
                    {undoSaving ? 'Przetwarzanie...' : '↶ Cofnij zmianę'}
                  </button>
                  <button
                    type="button"
                    className="plan-redo-button"
                    onClick={handleRedoLastChange}
                    disabled={redoCount === 0 || undoSaving || manualEntrySaving || manualClearSaving}
                    title={redoCount > 0 ? 'Przywróć ostatnio cofniętą zmianę w tym planie' : 'Brak zmian do przywrócenia'}
                  >
                    {undoSaving ? 'Przetwarzanie...' : '↷ Przywróć zmianę'}
                  </button>
                </>
              )}
              <button type="button" disabled={!isPlanner} onClick={handleEditToggle}>
                {isEditing ? 'Zakończ edycję' : '✏️ Edytuj'}
              </button>
              <div className="plan-export-controls">
                    <label className="plan-export-name">
                      Nazwa pliku eksportu (opcjonalnie)
                      <input
                        type="text"
                        value={exportFileName}
                        onChange={(e) => setExportFileName(e.target.value)}
                        placeholder="np. plan_zajec_semestr_1"
                      />
                    </label>
                    <button type="button" onClick={() => {
                      setExportStatus('');
                      handleExportToExcel(schedule, (currentStudyMode === 'STAC' || currentStudyMode === 'ST') ? fullTimeDaysOrder : partTimeDaysOrder, dayLabels, activeGroupFilter, semesterForHeader, exportFileName, {
                        semester: semesterForHeader,
                        studyMode: currentStudyMode,
                        specialization: selectedSpecializationFilter,
                        group: activeGroupFilter,
                        selectedPlanLabel,
                        onNotify: setExportStatus,
                      });
                    }}>
                      📥 Eksportuj (Excel)
                    </button>
                    <button type="button" onClick={() => {
                      setExportStatus('');
                      handleExportToPdf(schedule, (currentStudyMode === 'STAC' || currentStudyMode === 'ST') ? fullTimeDaysOrder : partTimeDaysOrder, dayLabels, activeGroupFilter, semesterForHeader, exportFileName, {
                        semester: semesterForHeader,
                        studyMode: currentStudyMode,
                        specialization: selectedSpecializationFilter,
                        group: activeGroupFilter,
                        selectedPlanLabel,
                        onNotify: setExportStatus,
                      });
                    }}>
                      🖨️ Eksportuj (PDF)
                    </button>
                    {exportStatus && <p className="plan-edit-status" role="status">{exportStatus}</p>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default ViewPlan
