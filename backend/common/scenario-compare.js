// Porównywanie scenariuszy planów zapisanych w tabeli raport.
// Funkcje operują na czystych obiektach raportu (zawartość kolumny raport.zawartosc).

const parseReport = (value) => {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const getVariantEntries = (variant) => (Array.isArray(variant?.plan) ? variant.plan : []);

const getEntryIdentity = (entry) => [
  entry?.courseId ?? entry?.sourceId ?? entry?.id ?? '',
  entry?.name ?? entry?.fullName ?? '',
  entry?.type ?? '',
  entry?.group ?? '',
  entry?.lecturer ?? '',
].map((part) => String(part ?? '').trim()).join('|');

const getEntryPlacement = (entry) => ({
  day: String(entry?.day ?? '').trim(),
  time: String(entry?.time ?? '').trim(),
  room: String(entry?.room ?? entry?.roomId ?? '').trim(),
  duration: String(entry?.duration ?? '').trim(),
});

const normalizeTimeRange = (value) => String(value || '').replace(/\s+/g, ' ').trim();

const summarizeReport = (reportValue) => {
  const report = parseReport(reportValue) || {};
  const results = report.results && typeof report.results === 'object' ? report.results : {};
  const variants = [];
  let scheduledCount = 0;
  let unscheduledCount = 0;
  const dayCounts = {};

  for (const [key, variant] of Object.entries(results)) {
    const entries = getVariantEntries(variant);
    const unscheduled = Array.isArray(variant?.unscheduled) ? variant.unscheduled : [];
    scheduledCount += entries.length;
    unscheduledCount += unscheduled.length;
    entries.forEach((entry) => {
      const day = String(entry?.day || '').trim();
      if (day) dayCounts[day] = (dayCounts[day] || 0) + 1;
    });
    variants.push({
      key,
      scheduledCount: entries.length,
      unscheduledCount: unscheduled.length,
      stats: variant?.stats || null,
      activeDays: Array.isArray(variant?.activeDays) ? variant.activeDays : [],
    });
  }

  const dayUsage = Object.entries(dayCounts)
    .map(([day, count]) => ({ day, count }))
    .sort((a, b) => b.count - a.count || a.day.localeCompare(b.day));

  return {
    variants,
    scheduledCount,
    unscheduledCount,
    variantCount: variants.length,
    dayUsage,
    hasConflicts: unscheduledCount > 0,
  };
};

const compareReports = (baseReportValue, targetReportValue) => {
  const baseReport = parseReport(baseReportValue) || {};
  const targetReport = parseReport(targetReportValue) || {};
  const baseResults = baseReport.results && typeof baseReport.results === 'object' ? baseReport.results : {};
  const targetResults = targetReport.results && typeof targetReport.results === 'object' ? targetReport.results : {};

  const allKeys = [...new Set([...Object.keys(baseResults), ...Object.keys(targetResults)])];
  const perVariant = {};
  const total = {
    added: 0,
    removed: 0,
    moved: 0,
    roomChanged: 0,
    unchanged: 0,
    changes: 0,
  };

  allKeys.forEach((key) => {
    const baseEntries = getVariantEntries(baseResults[key]);
    const targetEntries = getVariantEntries(targetResults[key]);
    const baseMap = new Map(baseEntries.map((entry) => [getEntryIdentity(entry), entry]));
    const targetMap = new Map(targetEntries.map((entry) => [getEntryIdentity(entry), entry]));

    const added = [];
    const removed = [];
    const moved = [];
    const roomChanged = [];
    const unchanged = [];

    for (const [identity, targetEntry] of targetMap.entries()) {
      const baseEntry = baseMap.get(identity);
      if (!baseEntry) {
        added.push(targetEntry);
        continue;
      }
      const basePlacement = getEntryPlacement(baseEntry);
      const targetPlacement = getEntryPlacement(targetEntry);
      const timeChanged = basePlacement.day !== targetPlacement.day
        || normalizeTimeRange(basePlacement.time) !== normalizeTimeRange(targetPlacement.time);
      if (timeChanged) {
        moved.push({ before: baseEntry, after: targetEntry });
      }
      if (basePlacement.room !== targetPlacement.room) {
        roomChanged.push({ before: baseEntry, after: targetEntry });
      }
      if (!timeChanged && basePlacement.room === targetPlacement.room) {
        unchanged.push(targetEntry);
      }
    }

    for (const [identity, baseEntry] of baseMap.entries()) {
      if (!targetMap.has(identity)) {
        removed.push(baseEntry);
      }
    }

    const variantDiff = {
      added,
      removed,
      moved,
      roomChanged,
      unchangedCount: unchanged.length,
    };
    perVariant[key] = variantDiff;

    total.added += added.length;
    total.removed += removed.length;
    total.moved += moved.length;
    total.roomChanged += roomChanged.length;
    total.unchanged += unchanged.length;
  });
  total.changes = total.added + total.removed + total.moved + total.roomChanged;

  return {
    variants: perVariant,
    totals: total,
    baseSummary: summarizeReport(baseReportValue),
    targetSummary: summarizeReport(targetReportValue),
  };
};

module.exports = {
  parseReport,
  summarizeReport,
  compareReports,
  getEntryIdentity,
};
