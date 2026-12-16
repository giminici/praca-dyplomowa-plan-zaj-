import {
    getPlannerSemesters,
    normalizeSpecializationValue,
    normalizeStudyMode,
    parsePlanVariantKey,
    courseMatchesSelectedSpecialization,
    isGeneralSpecialization,
    planVariantMatchesSelectedSpecialization,
} from '../planist/planFilters.js';
import { scheduleEntryMatchesSearch } from '../shared/scheduleSearch.js';

export const getGuestSpecializationOptions = (semester, availableSpecs = []) => {
    const options = semester === '1'
        ? ['INF', 'IDSI']
        : availableSpecs.filter((specialization) => !['INF', 'IDSI'].includes(
            normalizeSpecializationValue(specialization),
        ));
    return [...new Set(options)];
};

export const getDefaultGuestSpecialization = (semester, currentSpecialization = '') => {
    const current = normalizeSpecializationValue(currentSpecialization);
    const options = getGuestSpecializationOptions(semester, ['Ogólne', 'CTS', 'IOSI', 'ISP', 'CTS+ISP', 'CTS+IOSI', 'CTS+IOSI+ISP']);
    if (options.some((option) => normalizeSpecializationValue(option) === current)) return current;
    return semester === '1' ? 'INF' : 'CTS';
};

export function collectGuestPlanFilters(plansData) {
    if (!plansData || !plansData.results || typeof plansData.results !== 'object') {
        return {
            availableLecturers: ['all'],
            availableRooms: ['all'],
        };
    }

    const lecturerSet = new Set(['all']);
    const roomSet = new Set(['all']);

    Object.values(plansData.results).forEach((planData) => {
        if (!planData || !Array.isArray(planData.plan)) return;

        planData.plan.forEach((item) => {
            if (item && typeof item.lecturer === 'string' && item.lecturer.trim()) {
                lecturerSet.add(item.lecturer.trim());
            }
            if (item && typeof item.room === 'string' && item.room.trim()) {
                roomSet.add(item.room.trim());
            }
        });
    });

    return {
        availableLecturers: [...lecturerSet].sort((a, b) => {
            if (a === 'all') return -1;
            if (b === 'all') return 1;
            return a.localeCompare(b, 'pl');
        }),
        availableRooms: [...roomSet].sort((a, b) => {
            if (a === 'all') return -1;
            if (b === 'all') return 1;
            return a.localeCompare(b, 'pl');
        }),
    };
}

export function filterGuestPlanData(plansData, filters = {}) {
    if (!plansData) return null;

    const {
        filterText = '',
        specFilter = 'all',
        semesterFilter = 'all',
        studyModeFilter = 'all',
        lecturerFilter = 'all',
        roomFilter = 'all',
    } = filters;

    const sourceResults = plansData.results && typeof plansData.results === 'object'
        ? plansData.results
        : {};
    const groupedVariants = new Map();

    Object.entries(sourceResults).forEach(([key, variant]) => {
        if (!variant || !Array.isArray(variant.plan)) return;
        const { semester, specialization, studyMode } = parsePlanVariantKey(key);
        const mode = normalizeStudyMode(studyMode);
        if (semesterFilter !== 'all' && !getPlannerSemesters(semester).includes(semesterFilter)) return;
        if (studyModeFilter !== 'all' && mode !== studyModeFilter) return;
        if (key === 'Przedmioty wielosemestralne') return;

        const planItems = variant.plan;
        const isRelevantSemester = ['1', '5', '6', '8'].includes(semester);
        const planSpecialization = String(specialization || '').trim();
        const filteredItems = planItems
            .filter((item) => {
                if (!isRelevantSemester || specFilter === 'all') return true;
                const itemSpecialization = item.specjalnosc || item.specialization || '';
                if (!isGeneralSpecialization(itemSpecialization)) {
                    return courseMatchesSelectedSpecialization(itemSpecialization, specFilter);
                }
                if (specFilter === 'Ogólne') {
                    return isGeneralSpecialization(planSpecialization);
                }
                return isGeneralSpecialization(planSpecialization)
                    || planVariantMatchesSelectedSpecialization(planSpecialization, specFilter);
            });
        const includeEmptyVariant = planItems.length === 0 && (
            specFilter === 'all'
            || (specFilter === 'Ogólne'
                ? isGeneralSpecialization(planSpecialization)
                : isRelevantSemester && (
                    isGeneralSpecialization(planSpecialization)
                    || planVariantMatchesSelectedSpecialization(planSpecialization, specFilter)
                ))
        );
        if (!filteredItems.length && !includeEmptyVariant) return;

        const groupKey = `${semester}|${mode}`;
        if (!groupedVariants.has(groupKey)) {
            groupedVariants.set(groupKey, {
                key: `${semester}|${specFilter === 'all' ? 'Ogólne' : specFilter}|${mode}`,
                variants: [],
            });
        }
        groupedVariants.get(groupKey).variants.push({
            ...variant,
            sourcePlanKeys: [key],
            plan: filteredItems,
        });
    });

    const results = {};
    groupedVariants.forEach(({ key, variants }) => {
        const seenItems = new Set();
        const combined = {
            plan: [],
            unscheduled: [],
            stats: null,
            columnWidths: {},
            activeDays: [],
            sourcePlanKeys: [],
        };
        const seenUnscheduled = new Set();
        const activeDays = new Set();

        variants.forEach((variant) => {
            combined.sourcePlanKeys.push(...(variant.sourcePlanKeys || []));
            variant.plan.forEach((item) => {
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
                if (!seenItems.has(itemKey)) {
                    seenItems.add(itemKey);
                    combined.plan.push(item);
                }
            });
            (variant.unscheduled || []).forEach((item) => {
                const itemKey = item.id ?? JSON.stringify(item);
                if (!seenUnscheduled.has(itemKey)) {
                    seenUnscheduled.add(itemKey);
                    combined.unscheduled.push(item);
                }
            });
            Object.entries(variant.columnWidths || {}).forEach(([day, width]) => {
                if (width === 'wide') combined.columnWidths[day] = 'wide';
            });
            (variant.activeDays || []).forEach((day) => activeDays.add(day));
        });

        combined.activeDays = [...activeDays];
        combined.sourcePlanKeys = [...new Set(combined.sourcePlanKeys)];
        combined.plan = combined.plan.filter((item) => {
            return scheduleEntryMatchesSearch(item, filterText)
                && (lecturerFilter === 'all' || item.lecturer === lecturerFilter)
                && (roomFilter === 'all' || item.room === roomFilter);
        });

        if (combined.plan.length > 0 || combined.unscheduled.length > 0) {
            results[key] = combined;
        }
    });

    return { ...plansData, results };
}

export function getCurrentGuestPlanSnapshots(planList) {
    const snapshotsByPlanId = new Map();
    (Array.isArray(planList) ? planList : []).forEach((plan) => {
        if (!plan?.planKey || !plan.planId) return;
        const planId = String(plan.planId);
        if (!snapshotsByPlanId.has(planId)) {
            snapshotsByPlanId.set(planId, {
                planId: plan.planId,
                date: plan.date,
                label: plan.label,
                manual: Boolean(plan.manual),
                semesterModes: new Set(),
                planKeys: new Set(),
            });
        }
        const snapshot = snapshotsByPlanId.get(planId);
        const { semester, studyMode } = parsePlanVariantKey(plan.planKey);
        const mode = normalizeStudyMode(studyMode);
        getPlannerSemesters(semester).forEach((value) => {
            snapshot.semesterModes.add(`${value}|${mode}`);
        });
        snapshot.planKeys.add(plan.planKey);
    });

    return [...snapshotsByPlanId.values()].map((snapshot) => ({
        ...snapshot,
        semesterModes: [...snapshot.semesterModes],
        planKeys: [...snapshot.planKeys],
    }));
}

export function getLatestGuestPlanSnapshots(planList) {
    const latestBySemesterMode = new Map();
    const latestManualByVariant = new Map();
    [...(Array.isArray(planList) ? planList : [])]
        .sort((left, right) => {
            const dateDifference = new Date(right.date || 0) - new Date(left.date || 0);
            return dateDifference || Number(right.planId) - Number(left.planId);
        })
        .forEach((plan) => {
            if (!plan?.planKey || !plan.planId) return;
            const variant = parsePlanVariantKey(plan.planKey);
            const mode = normalizeStudyMode(variant.studyMode);
            getPlannerSemesters(variant.semester).forEach((semester) => {
                const semesterModeKey = `${semester}|${mode}`;
                if (plan.manual) {
                    const manualVariantKey = `${semesterModeKey}|${normalizeSpecializationValue(variant.specialization)}`;
                    if (!latestManualByVariant.has(manualVariantKey)) {
                        latestManualByVariant.set(manualVariantKey, { ...plan, semesterModeKey });
                    }
                } else if (!latestBySemesterMode.has(semesterModeKey)) {
                    latestBySemesterMode.set(semesterModeKey, plan);
                }
            });
        });

    const createSnapshot = (plan, manual) => ({
        planId: plan.planId,
        date: plan.date,
        label: plan.label,
        manual,
        semesterModes: new Set(),
        planKeys: new Set(),
    });
    const generatedSnapshotsByPlanId = new Map();
    latestBySemesterMode.forEach((plan, semesterModeKey) => {
        const planId = String(plan.planId);
        if (!generatedSnapshotsByPlanId.has(planId)) {
            generatedSnapshotsByPlanId.set(planId, createSnapshot(plan, false));
        }
        const snapshot = generatedSnapshotsByPlanId.get(planId);
        snapshot.semesterModes.add(semesterModeKey);
        snapshot.planKeys.add(plan.planKey);
    });

    const manualSnapshotsByPlanId = new Map();
    const manualSemesterModes = new Set();
    latestManualByVariant.forEach((plan) => {
        const planId = String(plan.planId);
        manualSemesterModes.add(plan.semesterModeKey);
        if (!manualSnapshotsByPlanId.has(planId)) {
            manualSnapshotsByPlanId.set(planId, createSnapshot(plan, true));
        }
        const snapshot = manualSnapshotsByPlanId.get(planId);
        snapshot.semesterModes.add(plan.semesterModeKey);
        snapshot.planKeys.add(plan.planKey);
    });

    const generatedSnapshots = [...generatedSnapshotsByPlanId.values()]
        .map((snapshot) => {
            const semesterModes = [...snapshot.semesterModes]
                .filter((semesterMode) => !manualSemesterModes.has(semesterMode));
            const activeSemesterModes = new Set(semesterModes);
            const planKeys = [...snapshot.planKeys].filter((planKey) => {
                const { semester, studyMode } = parsePlanVariantKey(planKey);
                const mode = normalizeStudyMode(studyMode);
                return getPlannerSemesters(semester)
                    .some((value) => activeSemesterModes.has(`${value}|${mode}`));
            });
            return { ...snapshot, semesterModes, planKeys };
        })
        .filter((snapshot) => snapshot.semesterModes.length > 0);

    return [
        ...generatedSnapshots,
        ...manualSnapshotsByPlanId.values(),
    ].map((snapshot) => ({
        ...snapshot,
        semesterModes: [...snapshot.semesterModes],
        planKeys: [...snapshot.planKeys],
    }));
}
