import { useState, useMemo, useEffect, useRef } from 'react';
import '../App.css';
import {
    copyScheduleEntriesForOverride,
    formatOverrideDate,
    normalizeOverrideDate,
    scheduleDayNames,
} from './dayOverrides.js';
import { getObjectiveSummary } from './objectiveReport.js';
import { getPlanWeekNumber } from '../public/guestPlanWeeks.js';
import PlanExportControls from '../shared/PlanExportControls.jsx';
import PlanMobileAgenda from '../shared/PlanMobileAgenda.jsx';
import {
    getDropPreviewPosition,
    getDropStartTime,
    getGrabbedTimeOffset,
    isDropWithinSchedule,
} from './scheduleDragPlacement.js';
import { guardDragScrollJumps } from './scheduleDragScrollGuard.js';

const parseTimeToMinutes = (timeString) => {
    if (!timeString) return null;
    const [hours, minutes] = timeString.split(':').map((part) => Number(part.trim()));
    if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;
    return hours * 60 + minutes;
};

const formatMinutesToTime = (minutes) => {
    if (minutes == null || Number.isNaN(minutes)) return '';
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
};

const stringToHslColor = (str, s = 60, l = 55) => {
    if (!str) return `hsl(208, 73%, 60%)`; // Kolor domyślny
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = str.charCodeAt(i) + ((hash << 5) - hash);
        hash &= hash; // Konwersja do 32-bitowej liczby całkowitej
    }
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, ${s}%, ${l}%)`;
};

// Komponent do renderowania siatki planu
const PlanGrid = ({ planData, studyMode, columnWidths = {}, activeDays = [], isEditable = false, onMoveEntry, weekNumber = null, mobileAgenda = false }) => {
    const days = useMemo(() => {
        let defaultDays;
        if (isEditable) {
            defaultDays = studyMode === 'NSTAC'
                ? ['Piątek', 'Sobota', 'Niedziela']
                : ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek'];
        } else if (activeDays && activeDays.length > 0) {
            defaultDays = activeDays;
        } else if (studyMode === 'NSTAC') {
            defaultDays = ['Piątek', 'Sobota', 'Niedziela'];
        } else {
            defaultDays = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek'];
        }

        const copiedDays = planData
            .filter((item) => item.isDayOverrideCopy)
            .map((item) => item.day)
            .filter((day) => day && !defaultDays.includes(day));
        return [...defaultDays, ...new Set(copiedDays)];
    }, [studyMode, activeDays, isEditable, planData]);

    const schedule = useMemo(() => {
        if (!planData || planData.length === 0) {
            return { timeSlots: [], cells: {}, covered: new Set() };
        }

        const events = planData.map((item) => {
            const [startTime = '', endTime = ''] = (item.time || '').split(' - ').map((value) => value.trim());
            const startMinutes = parseTimeToMinutes(startTime);
            const endMinutes = parseTimeToMinutes(endTime);
            const duration = (startMinutes != null && endMinutes != null && endMinutes > startMinutes)
                ? endMinutes - startMinutes
                : 60;
            return {
                ...item,
                startTime,
                endTime,
                startMinutes,
                endMinutes: endMinutes || (startMinutes != null ? startMinutes + duration : null),
                duration,
                rowSpan: Math.max(1, Math.ceil(duration / 15)),
            };
        }).filter((item) => item.day && item.startMinutes != null && item.endMinutes != null);

        if (events.length === 0) {
            return { timeSlots: [], cells: {}, covered: new Set() };
        }

        const minStart = Math.min(...events.map((item) => item.startMinutes));
        const maxEnd = Math.max(...events.map((item) => item.endMinutes));
        const alignedStart = Math.floor(minStart / 15) * 15;
        let alignedEnd = Math.ceil(maxEnd / 15) * 15;

        // Upewnij się, że siatka jest rysowana co najmniej do 21:00
        const minEndTime = 21 * 60;
        if (alignedEnd < minEndTime) {
            alignedEnd = minEndTime;
        }

        const timeSlots = [];
        for (let minute = alignedStart; minute < alignedEnd; minute += 15) {
            timeSlots.push(minute);
        }

        const cells = {};
        const covered = new Set();

        const eventsByDay = {};
        events.forEach((item) => {
            if (!eventsByDay[item.day]) eventsByDay[item.day] = [];
            eventsByDay[item.day].push(item);
        });

        Object.entries(eventsByDay).forEach(([day, dayEvents]) => {
            dayEvents.sort((a, b) => a.startMinutes - b.startMinutes);
            let parallelGroupStart = null;
            let parallelGroupEnd = null;

            dayEvents.forEach((item) => {
                const sameSegment = parallelGroupStart != null && item.startMinutes < parallelGroupEnd;
                if (!sameSegment) {
                    parallelGroupStart = item.startMinutes;
                    parallelGroupEnd = item.startMinutes + item.duration;
                } else {
                    parallelGroupEnd = Math.max(parallelGroupEnd, item.startMinutes + item.duration);
                }

                const layoutStartMinutes = Math.floor(parallelGroupStart / 15) * 15;
                const key = `${day}|${layoutStartMinutes}`;
                if (!cells[key]) cells[key] = [];
                item.offsetSlots = Math.max(0, Math.ceil((item.startMinutes - layoutStartMinutes) / 15));
                cells[key].push(item);
            });
        });

        Object.entries(cells).forEach(([key, cellEvents]) => {
            const [day, start] = key.split('|');
            const startMinutes = Number(start);
            const groupEnd = Math.max(...cellEvents.map((item) => item.startMinutes + item.duration));
            for (let minute = startMinutes; minute < groupEnd; minute += 15) {
                covered.add(`${day}|${minute}`);
            }
        });

        return { timeSlots, cells, covered };
    }, [planData]);

    const { timeSlots } = schedule;
    const [slotHeight] = useState(32);
    const [moveStatus, setMoveStatus] = useState('');
    const dragOverCellRef = useRef(null);
    const draggedEntryRef = useRef(null);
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

    const getDropSlotOffset = (event, rowSpan) => {
        const cellBounds = event.currentTarget.getBoundingClientRect();
        const slotOffset = Math.floor(Math.max(0, event.clientY - cellBounds.top) / slotHeight);
        return Math.min(Math.max(0, slotOffset), Math.max(0, rowSpan - 1));
    };

    const getDropStartMinutes = (event, startMinutes, rowSpan, dragEntry) => {
        const dropTime = getDropStartTime(
            formatMinutesToTime(startMinutes),
            getDropSlotOffset(event, rowSpan),
            dragEntry?.grabOffsetMinutes ?? 0
        );
        return dropTime ? parseTimeToMinutes(dropTime) : null;
    };

    const handleDrop = async (event, day, startMinutes, rowSpan) => {
        event.preventDefault();
        clearDragPreview();
        let dragEntry = draggedEntryRef.current;
        let serialized = '';
        try {
            serialized = event.dataTransfer.getData('application/json')
                || event.dataTransfer.getData('text/plain');
        } catch {
            // The drag reference still contains the entry if the browser blocks payload access.
        }
        if (!dragEntry && serialized) {
            try {
                dragEntry = JSON.parse(serialized);
            } catch {
                // Older clients may send only the course ID.
            }
        }
        const courseId = dragEntry?.courseId ?? (serialized && /^\d+$/.test(serialized) ? serialized : null);
        if (!courseId || !onMoveEntry) return;

        const dropStartMinutes = getDropStartMinutes(event, startMinutes, rowSpan, dragEntry);
        const dropStartTime = dropStartMinutes == null ? null : formatMinutesToTime(dropStartMinutes);
        const durationMinutes = Number(dragEntry?.durationMinutes) || 15;
        if (!isDropWithinSchedule(dropStartTime, durationMinutes)) {
            setMoveStatus('Przeniesienie musi mieścić się w godzinach 07:00–21:00.');
            return;
        }

        dragDropPendingRef.current = true;
        setMoveStatus('Zapisywanie zmiany...');
        try {
            await onMoveEntry({
                courseId,
                planEntryId: dragEntry?.planEntryId ?? null,
                previousDay: dragEntry?.previousDay ?? null,
                previousStartTime: dragEntry?.previousStartTime ?? null,
                day,
                startTime: dropStartTime,
            });
            setMoveStatus('Zapisano nowy termin zajęć.');
        } catch (error) {
            setMoveStatus(error.message || 'Nie udało się przenieść zajęć.');
        } finally {
            scheduleDragScrollGuardRelease();
        }
    };

    if (!planData || planData.length === 0) {
        const emptyMessage = weekNumber == null
            ? 'Brak zaplanowanych zajęć dla tego semestru.'
            : `Brak zaplanowanych zajęć w tygodniu ${weekNumber}.`;
        return <p style={{ marginTop: '1rem', fontWeight: 'bold' }}>{emptyMessage}</p>;
    }

    return (
        <>
            {isEditable && <p className="plan-edit-status" role="status">{moveStatus || 'Przeciągnij zajęcia na wolne pole planu.'}</p>}
            <div className={`schedule-wrapper${mobileAgenda ? ' schedule-wrapper--mobile-agenda' : ''}`} style={{ '--slot-height': `${slotHeight}px` }}>
                <table className="schedule-table">
                    <thead>
                        <tr>
                            <th style={{ minWidth: '90px' }}>Godzina</th>
                            {days.map(day => <th key={day} style={columnWidths[day] === 'wide' ? { minWidth: '240px' } : {}}>{day}</th>)}
                        </tr>
                    </thead>
                    <tbody>
                        {timeSlots.map((time) => (
                            <tr key={time}>
                                <td className="time-cell">{formatMinutesToTime(time)}</td>
                                {days.map((day) => {
                                    const eventKey = `${day}|${time}`;
                                    if (schedule.covered.has(eventKey) && !schedule.cells[eventKey]) {
                                        return null;
                                    }

                                    const eventsForCell = schedule.cells[eventKey] || [];
                                    const rowSpan = eventsForCell.length > 0
                                        ? Math.max(1, Math.ceil(Math.max(...eventsForCell.map((item) => item.startMinutes + item.duration - time)) / 15))
                                        : 1;

                                    return (
                                        <td
                                            key={day}
                                            className={`plan-cell${isEditable ? ' plan-cell--drop-target' : ''}`}
                                            rowSpan={rowSpan}
                                            onDragOver={isEditable ? (event) => {
                                                event.preventDefault();
                                                const dragEntry = draggedEntryRef.current;
                                                const durationMinutes = Number(dragEntry?.durationMinutes) || 15;
                                                const slotOffset = getDropSlotOffset(event, rowSpan);
                                                const dropStartTime = getDropStartTime(
                                                    formatMinutesToTime(time),
                                                    slotOffset,
                                                    dragEntry?.grabOffsetMinutes ?? 0
                                                );
                                                if (!isDropWithinSchedule(dropStartTime, durationMinutes)) {
                                                    event.dataTransfer.dropEffect = 'none';
                                                    if (dragOverCellRef.current === event.currentTarget) clearDragPreview();
                                                    return;
                                                }
                                                event.dataTransfer.dropEffect = 'move';
                                                const preview = getDropPreviewPosition(
                                                    slotOffset,
                                                    dragEntry?.grabOffsetMinutes ?? 0,
                                                    durationMinutes
                                                );
                                                updateDragPreview(event.currentTarget, preview.offsetSlots, preview.slotCount);
                                            } : undefined}
                                            onDragLeave={(event) => {
                                                if (event.currentTarget.contains(event.relatedTarget)) return;
                                                if (dragOverCellRef.current === event.currentTarget) clearDragPreview();
                                            }}
                                            onDrop={isEditable ? (event) => handleDrop(event, day, time, rowSpan) : undefined}
                                        >
                                            {eventsForCell.length > 0 ? (
                                                <div
                                                    className={`plan-cell-content${eventsForCell.some((event) => event.offsetSlots > 0) ? ' plan-cell-content--staggered' : ''}`}
                                                    style={{ '--plan-columns': eventsForCell.length, gridTemplateColumns: `repeat(${eventsForCell.length}, minmax(0, 1fr))` }}
                                                >
                                                    {eventsForCell.map((event, index) => {
                                                        const blockStyle = {
                                                            height: `calc(${event.rowSpan} * var(--slot-height))`,
                                                            minHeight: `calc(${event.rowSpan} * var(--slot-height))`,
                                                            alignSelf: 'start',
                                                            transform: `translateY(calc(${event.offsetSlots} * var(--slot-height)))`,
                                                        };
                                                const periodKey = event.data_rozpoczecia ? `${event.data_rozpoczecia}|${event.data_zakonczenia}` : null;
                                                if (periodKey) {
                                                    // Dodaje kolorowy pasek po lewej stronie dla zajęć z tego samego okresu
                                                    blockStyle.borderLeft = `5px solid ${stringToHslColor(periodKey, 60, 55)}`;
                                                }

                                                        return (
                                                            <div
                                                                key={event.overrideCopyId || event.courseId || index}
                                                                className={`plan-block plan-block--other${isEditable && event.courseId != null && !event.isDayOverrideCopy ? ' plan-block--draggable' : ''}`}
                                                                style={blockStyle}
                                                                draggable={Boolean(isEditable && event.courseId != null && !event.isDayOverrideCopy)}
                                                                onDragStart={isEditable && event.courseId != null && !event.isDayOverrideCopy ? (dragEvent) => {
                                                                    const blockBounds = dragEvent.currentTarget.getBoundingClientRect();
                                                                    releaseDragScrollGuard();
                                                                    dragScrollGuardRef.current = guardDragScrollJumps(dragEvent.currentTarget);
                                                                    // Pin the viewport from drag start so native drag auto-scroll or
                                                                    // layout updates cannot move the plan out of view.
                                                                    dragScrollGuardRef.current.preserveCurrentScroll();
                                                                    const dragEntry = {
                                                                        courseId: event.courseId,
                                                                        planEntryId: event.planEntryId ?? null,
                                                                        previousDay: event.day ?? day,
                                                                        previousStartTime: event.startTime ?? null,
                                                                        durationMinutes: Number(event.duration) || 15,
                                                                        grabOffsetMinutes: getGrabbedTimeOffset(
                                                                            dragEvent.clientY,
                                                                            blockBounds.top,
                                                                            Number(event.duration) || 15
                                                                        ),
                                                                    };
                                                                    draggedEntryRef.current = dragEntry;
                                                                    dragEvent.dataTransfer.setData('application/json', JSON.stringify(dragEntry));
                                                                    dragEvent.dataTransfer.setData('text/plain', JSON.stringify(dragEntry));
                                                                    dragEvent.dataTransfer.effectAllowed = 'move';
                                                                } : undefined}
                                                                onDragEnd={() => {
                                                                    clearDragPreview();
                                                                    draggedEntryRef.current = null;
                                                                    if (!dragDropPendingRef.current) {
                                                                        scheduleDragScrollGuardRelease();
                                                                    }
                                                                }}
                                                            >
                                                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'flex-start' }}>
                                                                    <div className="plan-block-title" title={event.fullName || event.name}>{event.name}</div>
                                                                    {event.group && event.group.toString().length > 0 ? <div className="group-badge">gr. {event.group}</div> : null}
                                                                </div>
                                                                <div className="time-label">{event.startTime} — {event.endTime}</div>
                                                                <div className="plan-block-details">
                                                                    {[event.type, event.specjalnosc, event.room, event.lecturer].filter(Boolean).join(' • ')}
                                                                </div>
                                                                {event.isDayOverrideCopy && (
                                                                    <div className="plan-occurrence-badge">
                                                                        Kopia zajęć z: {event.overrideSourceDay} — {formatOverrideDate(event.overrideDate)}
                                                                    </div>
                                                                )}
                                                                {event.data_rozpoczecia && (
                                                                    <div style={{ marginTop: 'auto', paddingTop: '6px', fontSize: '0.78rem', opacity: 0.85, borderTop: '1px solid rgba(255,255,255,0.18)' }}>
                                                                        {new Date(event.data_rozpoczecia).toLocaleDateString()} — {new Date(event.data_zakonczenia).toLocaleDateString()}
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
            </div>
            {mobileAgenda && <PlanMobileAgenda entries={planData} />}
        </>
    );
};

function PlanViewer({
    plansData,
    isEditable = false,
    onMoveEntry,
    onAddDayOverride,
    onDeleteDayOverride,
    weekNumber = null,
    dayOverrideId = undefined,
    showVariantSelector = true,
    generationStatistics = null,
    showExport = false,
    exportFileNameBase = 'plan_zajec',
    exportCalendarName = 'Plan zajęć',
    printTitle = '',
    mobileAgenda = false,
}) {
    const normalizeStudyModeProp = (mode) => {
        const value = String(mode || '').trim().toUpperCase();
        if (value === 'NST' || value === 'NSTAC') return 'NSTAC';
        if (value === 'ST' || value === 'STAC') return 'STAC';
        return 'STAC';
    };

    const normalizePlanPayload = (payload) => {
        if (!payload || Array.isArray(payload) || typeof payload !== 'object') {
            return {};
        }

        if (payload.results && typeof payload.results === 'object' && !Array.isArray(payload.results)) {
            return payload.results;
        }

        if (payload.plan && typeof payload.plan === 'object' && !Array.isArray(payload.plan) && Object.values(payload.plan).some((value) => value && typeof value === 'object' && Array.isArray(value?.plan))) {
            return payload.plan;
        }

        if (payload.plans && typeof payload.plans === 'object' && !Array.isArray(payload.plans)) {
            return payload.plans;
        }

        if (Object.values(payload).some((value) => value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.plan))) {
            return payload;
        }

        if (payload.plan && Array.isArray(payload.plan)) {
            return { default: { plan: payload.plan, stats: payload.stats || null, label: payload.opis || 'Plan' } };
        }

        return {};
    };

    const storageKey = useMemo(() => {
        const planId = plansData?.metadata?.id_plan ?? 'default';
        return `planist:lastSelectedPlanVariant:${planId}`;
    }, [plansData?.metadata?.id_plan]);

    const [selectedVariant, setSelectedVariant] = useState(() => {
        if (typeof window === 'undefined') {
            return '';
        }

        try {
            return window.sessionStorage.getItem(storageKey) || '';
        } catch (error) {
            console.warn('Nie udało się odczytać wybranego wariantu planu.', error);
            return '';
        }
    });
    const [overrideDate, setOverrideDate] = useState('');
    const [overrideSourceDay, setOverrideSourceDay] = useState('friday');
    const [, setSelectedDayOverrideId] = useState('');
    const [overrideStatus, setOverrideStatus] = useState('');

    const normalizedPlans = useMemo(() => normalizePlanPayload(plansData), [plansData]);

    const variants = useMemo(() => {
        if (!normalizedPlans || Object.keys(normalizedPlans).length === 0) {
            return [];
        }

        return Object.entries(normalizedPlans).map(([key, value]) => {
            const [semesterRaw = 'all', specialization = 'Ogólne', studyMode = 'STAC'] = String(key).split('|');
            const semester = String(semesterRaw || '').trim();
            const label = `Semestr ${semester || 'all'}${specialization && specialization !== 'Ogólne' ? ` / ${specialization}` : ''} (${studyMode})`;
            return {
                key,
                label,
                plan: Array.isArray(value?.plan) ? value.plan : [],
                overrideSourcePlan: Array.isArray(value?.overrideSourcePlan) ? value.overrideSourcePlan : null,
                unscheduled: Array.isArray(value?.unscheduled) ? value.unscheduled : [],
                stats: value?.stats || null,
                columnWidths: value?.columnWidths || {},
                activeDays: value?.activeDays || [],
                studyMode: normalizeStudyModeProp(studyMode),
            };
        });
    }, [normalizedPlans]);

    // Wybrany wariant jest wartością pochodną: jawny wybór użytkownika,
    // zapamiętany wariant lub pierwszy wariant z danymi.
    const effectiveSelectedVariant = useMemo(() => {
        if (selectedVariant && variants.some((variant) => variant.key === selectedVariant)) {
            return selectedVariant;
        }
        if (!variants.length) {
            return '';
        }

        const restoredVariant = typeof window !== 'undefined'
            ? window.sessionStorage.getItem(storageKey)
            : null;
        if (restoredVariant && variants.some((variant) => variant.key === restoredVariant)) {
            return restoredVariant;
        }

        const firstVariantWithContent = variants.find((variant) => variant.plan && variant.plan.length > 0);
        return (firstVariantWithContent || variants[0]).key;
    }, [selectedVariant, storageKey, variants]);

    useEffect(() => {
        if (typeof window === 'undefined') {
            return;
        }

        try {
            if (effectiveSelectedVariant) {
                window.sessionStorage.setItem(storageKey, effectiveSelectedVariant);
            } else {
                window.sessionStorage.removeItem(storageKey);
            }
        } catch (error) {
            console.warn('Nie udało się zapisać wybranego wariantu planu.', error);
        }
    }, [effectiveSelectedVariant, storageKey]);

    const currentVariant = variants.find((variant) => variant.key === effectiveSelectedVariant) || null;
    const allDayOverrides = plansData?.metadata?.dayOverrides || plansData?.dayOverrides || [];
    const currentDayOverrides = allDayOverrides
        .map((override) => {
            const date = normalizeOverrideDate(override.date);
            return date ? { ...override, date } : null;
        })
        .filter(Boolean);
    const activeDayOverrides = dayOverrideId !== undefined && dayOverrideId !== null
        ? currentDayOverrides.filter((override) => String(override.id) === String(dayOverrideId))
        : weekNumber == null
            ? currentDayOverrides
            : currentDayOverrides.filter((override) => getPlanWeekNumber(new Date(`${override.date}T12:00:00`)) === weekNumber);
    const expandedPlan = currentVariant
        ? [
            ...currentVariant.plan,
            ...activeDayOverrides.flatMap((override) => copyScheduleEntriesForOverride(
                currentVariant.overrideSourcePlan || currentVariant.plan,
                override,
            )),
        ]
        : [];

    const handleAddDayOverride = async (event) => {
        event.preventDefault();
        if (!currentVariant || typeof onAddDayOverride !== 'function') return;
        setOverrideStatus('Zapisywanie wyjątku...');
        try {
            const override = await onAddDayOverride({
                date: overrideDate,
                sourceDay: overrideSourceDay,
            });
            setOverrideDate('');
            setSelectedDayOverrideId(String(override.id));
            setOverrideStatus('Zapisano wyjątek dnia.');
        } catch (error) {
            setOverrideStatus(error.message || 'Nie udało się zapisać wyjątku dnia.');
        }
    };

    const handleDeleteDayOverride = async (override) => {
        if (typeof onDeleteDayOverride !== 'function') return;
        setOverrideStatus('Usuwanie wyjątku...');
        try {
            await onDeleteDayOverride(override.id);
            setSelectedDayOverrideId('');
            setOverrideStatus('Usunięto wyjątek dnia.');
        } catch (error) {
            setOverrideStatus(error.message || 'Nie udało się usunąć wyjątku dnia.');
        }
    };

    if (variants.length === 0) {
        return <p>Brak danych planu do wyświetlenia.</p>;
    }

    return (
        <>
            {showVariantSelector && variants.length > 1 && (
                <div className="form-row" style={{ alignItems: 'center', marginTop: '1rem', gap: '12px', display: 'flex', flexWrap: 'wrap' }}>
                    <label htmlFor="plan-key-select" style={{ marginRight: '10px', fontWeight: 'bold' }}>Wariant:</label>
                    <select id="plan-key-select" value={effectiveSelectedVariant} onChange={(event) => setSelectedVariant(event.target.value)}>
                        {variants.map((variant) => (
                            <option key={variant.key} value={variant.key}>{variant.label}</option>
                        ))}
                    </select>
                </div>
            )}

            {showExport && currentVariant && (
                <>
                    <div className="plan-print-header">
                        <h2>{printTitle || 'Plan zajęć'}</h2>
                        <p>
                            {currentVariant.label}
                            {' • wygenerowano '}
                            {new Date().toLocaleDateString('pl-PL')}
                        </p>
                    </div>
                    <PlanExportControls
                        entries={expandedPlan}
                        calendarName={`${exportCalendarName}${currentVariant.label ? ` — ${currentVariant.label}` : ''}`}
                        fileName={`${exportFileNameBase}_${currentVariant.key}`}
                    />
                </>
            )}

            {isEditable && currentVariant && typeof onAddDayOverride === 'function' && (
                <form onSubmit={handleAddDayOverride} className="form-row" style={{ alignItems: 'end', marginTop: '1rem', gap: '12px', display: 'flex', flexWrap: 'wrap' }}>
                    <label>
                        Data dnia specjalnego
                        <input type="date" value={overrideDate} onChange={(event) => setOverrideDate(event.target.value)} required />
                    </label>
                    <label>
                        Skopiuj zajęcia z dnia
                        <select value={overrideSourceDay} onChange={(event) => setOverrideSourceDay(event.target.value)}>
                            {Object.entries(scheduleDayNames).map(([day, label]) => (
                                    <option key={day} value={day}>{label}</option>
                            ))}
                        </select>
                    </label>
                    <button type="submit" disabled={!overrideDate}>Dodaj dzień specjalny</button>
                    {overrideStatus && <span className="plan-edit-status" role="status">{overrideStatus}</span>}
                </form>
            )}

            {isEditable && currentDayOverrides.length > 0 && (
                <ul className="day-override-list">
                    {currentDayOverrides.map((override) => (
                        <li key={override.id}>
                            {formatOverrideDate(override.date)} — kopia zajęć z dnia {scheduleDayNames[override.sourceDay] || override.sourceDay}
                            {typeof onDeleteDayOverride === 'function' && (
                                <button type="button" onClick={() => handleDeleteDayOverride(override)}>Usuń</button>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            {currentVariant?.stats && (
                <div className="stats-container">
                    <h4>Statystyki dla tego planu:</h4>
                    <p>Spełnienie ograniczeń twardych: <strong>{currentVariant.stats.hardOkPct
                        ?? (currentVariant.stats.hard?.total > 0
                            ? Math.round((currentVariant.stats.hard.ok / currentVariant.stats.hard.total) * 100)
                            : 100)}%</strong>
                        {currentVariant.stats.hard && (
                            <> ({currentVariant.stats.hard.ok} / {currentVariant.stats.hard.total})</>
                        )}</p>
                    <p>Spełnienie ograniczeń miękkich: <strong>{currentVariant.stats.softOkPct
                        ?? (currentVariant.stats.soft?.total > 0
                            ? Math.round((currentVariant.stats.soft.ok / currentVariant.stats.soft.total) * 100)
                            : 100)}%</strong>
                        {currentVariant.stats.soft && (
                            <> ({currentVariant.stats.soft.ok} / {currentVariant.stats.soft.total})</>
                        )}</p>
                    <p>Konflikty studentów: <strong>{currentVariant.stats.studentConflicts?.count || 0}</strong> (z {currentVariant.stats.studentConflicts?.totalStudents || 0} studentów)</p>
                    {currentVariant.stats.prefs && (
                        <p>
                            Spełnione preferencje: <strong>{currentVariant.stats.preferredOkPct
                                ?? (currentVariant.stats.prefs.total > 0
                                    ? Math.round((currentVariant.stats.prefs.ok / currentVariant.stats.prefs.total) * 100)
                                    : 100)}%</strong>
                            {' '}({currentVariant.stats.prefs.ok ?? 0} / {currentVariant.stats.prefs.total ?? 0})
                        </p>
                    )}
                    {currentVariant.stats.generationTimeMs != null && (
                        <p>Czas generowania: <strong>{(currentVariant.stats.generationTimeMs / 1000).toFixed(2)} s</strong></p>
                    )}
                    {currentVariant.stats.generationBreakdownMs && (
                        <p>
                            Etapy: przygotowanie {(currentVariant.stats.generationBreakdownMs.preparation / 1000).toFixed(2)} s,
                            {' '}solver {(currentVariant.stats.generationBreakdownMs.solver / 1000).toFixed(2)} s,
                            {' '}pozostałe operacje przed raportem {(currentVariant.stats.generationBreakdownMs.postSolverBeforeReport / 1000).toFixed(2)} s.
                        </p>
                    )}
                </div>
            )}

            {generationStatistics && (
                <div className="stats-container" aria-label="Statystyki generowania planu">
                    <h4>Podsumowanie generowania</h4>
                    <p><strong>Liczba zaplanowanych zajęć:</strong> {generationStatistics.scheduledCount}</p>
                    <p><strong>Liczba niezaplanowanych zajęć:</strong> {generationStatistics.unscheduledCount}</p>
                    {generationStatistics.generationTimeMs != null && (
                        <p><strong>Łączny czas generowania:</strong> {(Number(generationStatistics.generationTimeMs) / 1000).toFixed(2)} s</p>
                    )}
                    {generationStatistics.optimization ? (
                        <>
                            <p><strong>Status optymalizacji:</strong> {generationStatistics.optimization.status}</p>
                            {getObjectiveSummary(generationStatistics.optimization) ? (
                                <p><strong>{getObjectiveSummary(generationStatistics.optimization).label}:</strong>{' '}
                                    {getObjectiveSummary(generationStatistics.optimization).value.toFixed(2)}</p>
                            ) : (
                                <p><strong>Ogólny wynik funkcji celu CP-SAT:</strong> brak surowej wartości w raporcie.</p>
                            )}
                            {generationStatistics.optimization.solveTimeSeconds != null && (
                                <p><strong>Czas optymalizacji:</strong> {Number(generationStatistics.optimization.solveTimeSeconds).toFixed(2)} s</p>
                            )}
                            {generationStatistics.optimization.fallbackUsed && (
                                <p>
                                    Plan uzupełniono dodatkowym przebiegiem
                                    {' '}({generationStatistics.optimization.fallbackAlgorithm === 'cp-sat' ? 'CP-SAT' : 'heurystycznym'}).
                                </p>
                            )}
                        </>
                    ) : (
                        <p><strong>Wartość funkcji celu:</strong> niedostępna dla algorytmu heurystycznego</p>
                    )}
                </div>
            )}

            {currentVariant?.unscheduled?.length > 0 && (
                <div className="error-message" style={{ marginTop: '1rem', padding: '1rem' }}>
                    <strong>Nie udało się zaplanować {currentVariant.unscheduled.length} zajęć.</strong>
                    <ul style={{ marginTop: '0.75rem', paddingLeft: '1.25rem' }}>
                        {currentVariant.unscheduled.map((item, index) => (
                            <li key={item.id || `${item.name}-${index}`}>
                                {item.name || 'Zajęcia'}{item.lecturer ? ` — ${item.lecturer}` : ''}{item.group ? ` (gr. ${item.group})` : ''}
                                {item.reasons?.length > 0 && (
                                    <ul>
                                        {item.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                                    </ul>
                                )}
                            </li>
                        ))}
                    </ul>
                    {currentVariant.stats?.diagnosticSummary?.length > 0 && (
                        <ul aria-label="Podsumowanie ograniczeń">
                            {currentVariant.stats.diagnosticSummary.map(({ reason, count }) => (
                                <li key={reason}>{reason} ({count})</li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {currentVariant ? (
                <PlanGrid
                    planData={expandedPlan}
                    studyMode={currentVariant.studyMode}
                    columnWidths={currentVariant.columnWidths}
                    activeDays={currentVariant.activeDays}
                    isEditable={isEditable}
                    onMoveEntry={onMoveEntry}
                    weekNumber={weekNumber}
                    mobileAgenda={mobileAgenda}
                />
            ) : (
                <p>Wybierz wariant, aby zobaczyć plan.</p>
            )}
        </>
    );
}

export default PlanViewer;
