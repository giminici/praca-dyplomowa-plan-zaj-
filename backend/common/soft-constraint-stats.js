const { calculateBadGaps, normalizeDay, weekdays } = require('./utils');

const parseMaxWindowMinutes = (value) => {
  if (value == null || String(value).trim() === '') return null;
  const minutes = Number(value);
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : null;
};

const getAssignmentMemberships = (assignment) => {
  const memberships = [];
  const students = assignment.students instanceof Set
    ? [...assignment.students]
    : Array.isArray(assignment.students) ? assignment.students : [];
  students.forEach((studentId) => {
    if (studentId != null) memberships.push(`student:${studentId}`);
  });

  const rawGroups = Array.isArray(assignment.group)
    ? assignment.group.join(',')
    : String(assignment.group || '');
  const context = [
    String(assignment.semestr ?? assignment.semester ?? '').trim(),
    String(assignment.tryb ?? assignment.studyMode ?? '').trim().toUpperCase(),
    String(assignment.specjalnosc ?? assignment.specialization ?? '').trim().toLocaleLowerCase('pl-PL'),
  ];
  rawGroups.split(/\s*[,+/;&]\s*/)
    .map((group) => group.trim().toLocaleLowerCase('pl-PL'))
    .filter(Boolean)
    .forEach((group) => memberships.push(`group:${JSON.stringify([...context, group])}`));

  return [...new Set(memberships)];
};

const calculateMaxWindowStats = (plan, maxWindowMinutes) => {
  const assignmentsByMembershipAndDay = new Map();
  plan.forEach((assignment, index) => {
    const day = normalizeDay(assignment.day);
    if (!day || !Number.isFinite(Number(assignment.start))
      || !Number.isFinite(Number(assignment.duration))
      || Number(assignment.duration) <= 0) return;
    const item = {
      ...assignment,
      day,
      start: Number(assignment.start),
      duration: Number(assignment.duration),
      identity: `${assignment.courseId ?? assignment.sourceId ?? assignment.id ?? index}|${assignment.start}`,
    };
    getAssignmentMemberships(assignment).forEach((membership) => {
      const key = `${membership}|${day}`;
      const assignments = assignmentsByMembershipAndDay.get(key) || [];
      assignments.push(item);
      assignmentsByMembershipAndDay.set(key, assignments);
    });
  });

  const gaps = new Map();
  assignmentsByMembershipAndDay.forEach((assignments) => {
    const ordered = [...assignments].sort((left, right) => left.start - right.start);
    for (let index = 1; index < ordered.length; index += 1) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      const gapMinutes = current.start - (previous.start + previous.duration);
      if (gapMinutes < 0) continue;
      const pair = [previous.identity, current.identity].sort();
      gaps.set(`${current.day}|${pair.join('|')}`, gapMinutes);
    }
  });

  const gapValues = [...gaps.values()];
  return {
    ok: gapValues.filter((gap) => gap <= maxWindowMinutes).length,
    total: gapValues.length,
  };
};

const calculateSoftConstraintStats = (plan = [], rules = {}) => {
  const lateEnabled = rules.lateEnabled !== false;
  const windowsEnabled = rules.windowsEnabled !== false;
  const studyMode = String(rules.studyMode || 'STAC').toUpperCase();
  const stats = { ok: 0, total: 0 };

  if (lateEnabled) {
    stats.total += plan.length;
    stats.ok += plan.filter((assignment) => assignment.start / 60 < 17).length;
  }

  if (windowsEnabled) {
    const breakMinutes = studyMode === 'STAC' ? 15 : 8;
    for (const day of weekdays) {
      const dayAssignments = plan
        .filter((assignment) => normalizeDay(assignment.day) === day)
        .sort((left, right) => left.start - right.start);
      const gaps = Math.max(0, dayAssignments.length - 1);
      stats.total += gaps;
      stats.ok += Math.max(0, gaps - calculateBadGaps(dayAssignments, breakMinutes));
    }
  }

  const preferredTimeRange = rules.preferredTimeRange;
  if (Number.isFinite(Number(preferredTimeRange?.start))
    && Number.isFinite(Number(preferredTimeRange?.end))
    && Number(preferredTimeRange.end) >= Number(preferredTimeRange.start)) {
    stats.total += plan.length;
    stats.ok += plan.filter((assignment) => (
      Number(assignment.start) >= Number(preferredTimeRange.start)
      && Number(assignment.start) <= Number(preferredTimeRange.end)
    )).length;
  }

  const maxWindowMinutes = parseMaxWindowMinutes(rules.maxWindowMinutes);
  if (maxWindowMinutes != null) {
    const maxWindowStats = calculateMaxWindowStats(plan, maxWindowMinutes);
    stats.ok += maxWindowStats.ok;
    stats.total += maxWindowStats.total;
  }

  return {
    soft: stats,
    softOkPct: stats.total > 0 ? Math.max(0, Math.round((stats.ok / stats.total) * 100)) : 100,
  };
};

module.exports = { calculateSoftConstraintStats, calculateMaxWindowStats };
