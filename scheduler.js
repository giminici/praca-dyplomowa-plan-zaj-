const {
  weekdays,
  dayLabels,
  legacyDayMap,
  getSemesterNumbers,
  parseTime,
  formatTime,
  normalizeDay,
  normalizeRoomId,
  normalizeDurationMinutes,
  formatDuration,
  buildSlots,
  calculateBadGaps,
  isLectureType,
  toNumericIds,
  buildItemsFromRows,
  shuffleArray,
} = require('./utils');

const scorePlacement = (assignment, currentPlan, preferences, dayUsage, morningStartHourUsage) => {
  let score = 0;

  if (preferences.preferredLecturerDays.includes(assignment.day)) {
    score += 30;
  }

  const hourIndex = assignment.start / 60;
  score += (24 - hourIndex) * (preferences.latePreference / 100);
  score += (5 - dayUsage[assignment.day]) * (preferences.spreadPreference / 100);

  if (assignment.preferredStart != null) {
    score -= (Math.abs(assignment.start - assignment.preferredStart) / 60) * 2;
  }

  // Kara za "okienka" - puste przestrzenie między zajęciami
  const dayAssignments = currentPlan.filter((item) => item.day === assignment.day);
  const breakMinutes = (preferences && preferences.studyMode !== 'STAC') ? 8 : 15;
  const badGapsBefore = calculateBadGaps(dayAssignments, breakMinutes);
  const badGapsAfter = calculateBadGaps([...dayAssignments, assignment], breakMinutes);
  score -= (badGapsAfter - badGapsBefore) * (preferences.windowPreference / 50);

  if (assignment.lecturerId && preferences.lecturerPreferences && preferences.timeAndDayToSlotId) {
    const lecturerPrefs = preferences.lecturerPreferences[assignment.lecturerId];
    const daySlots = preferences.timeAndDayToSlotId[assignment.day];
    if (lecturerPrefs && daySlots) {
      const slotId = daySlots[assignment.start];
      if (slotId && lecturerPrefs[slotId]) {
        const penalty = Number(lecturerPrefs[slotId]) || 0;
        // Każdy punkt kary znacząco obniża atrakcyjność slotu
        score -= penalty * 5;
      }
    }
  }

  // Dla niestacjonarnych: zniechęcaj do planowania zbyt wielu zajęć praktycznych jednego dnia
  if (preferences.studyMode !== 'STAC') {
    const isStrictlyPractical = (item) => /^(lab|ćwic|cwic|proj)/i.test(item.type || '');
    if (isStrictlyPractical(assignment) && assignment.students?.size > 0) {
        const dayPracticalAssignments = currentPlan.filter(item => 
            item.day === assignment.day && isStrictlyPractical(item)
        );

        let studentConflictScore = 0;
        for (const studentId of assignment.students) {
            const studentPracticalCount = dayPracticalAssignments.filter(p => p.students?.has(studentId)).length;
            
            // Jeśli umieszczenie tych zajęć sprawi, że będzie to drugie (lub więcej) zajęcie praktyczne dla studenta
            if (studentPracticalCount >= 1) {
                // Zastosuj dużą karę za każde kolejne zajęcia praktyczne powyżej limitu
                studentConflictScore += 100 * studentPracticalCount;
            }
        }
        
        if (studentConflictScore > 0) {
            score -= studentConflictScore;
        }
    }
  }

  // Dla niestacjonarnych: preferuj praktyczne zaraz po wykładach
  if (preferences.studyMode !== 'STAC') {
    const isPractical = (item) => /ćwic|cwic|lab|proj|sem/i.test(item.type || '');

    if (isPractical(assignment)) {
        const dayAssignments = currentPlan.filter(item => item.day === assignment.day);
        const assignmentSemesters = getSemesterNumbers(assignment.semestr);
        let minBreak = Infinity;

        dayAssignments.forEach(placed => {
            if (!isLectureType(placed)) return;

            const placedSemesters = getSemesterNumbers(placed.semestr);
            if (!placedSemesters.some(s => assignmentSemesters.includes(s))) return;
            
            const lectureEnd = placed.start + placed.duration;

            if (lectureEnd < assignment.start) {
                const breakDuration = assignment.start - lectureEnd;
                
                const hasIntermediateClass = dayAssignments.some(other => {
                    if (other.start > lectureEnd && other.start < assignment.start) {
                        if (assignment.students?.size > 0 && other.students?.size > 0) {
                            for (const studentId of assignment.students) {
                                if (other.students.has(studentId)) return true;
                            }
                        }
                    }
                    return false;
                });

                if (!hasIntermediateClass && breakDuration < minBreak) {
                    minBreak = breakDuration;
                }
            }
        });

        if (minBreak <= 30) {
            let bonus = 50 * (30 - minBreak) / 15;
            // Dodatkowy, duży bonus, jeśli to laboratorium jest zaraz po wykładzie
            if (/lab/i.test(assignment.type || '')) {
                bonus += 150;
            }
            score += bonus;
        }
    }
  }

  // Dla stacjonarnych: promuj zróżnicowane godziny rozpoczęcia rano
  if (preferences.studyMode === 'STAC' && morningStartHourUsage) {
    const startHour = Math.floor(assignment.start / 60);
    if (morningStartHourUsage.hasOwnProperty(startHour)) {
      // Każde kolejne użycie tej samej godziny startowej rano daje karę.
      // To zachęci do wybierania innych godzin (8, 9, 10, 11) zanim zacznie się powtarzać.
      score -= morningStartHourUsage[startHour] * 100; // Zwiększona kara, aby wzmocnić efekt różnicowania
    }
  }

  // Bonus za umieszczanie zajęć z tego samego bloku (okres trwania) obok siebie
  if (assignment.data_rozpoczecia && assignment.data_zakonczenia) {
    const relatedAssignmentsInPlan = currentPlan.filter(placed =>
      placed.subjectId === assignment.subjectId &&
      String(placed.data_rozpoczecia) === String(assignment.data_rozpoczecia) &&
      String(placed.data_zakonczenia) === String(assignment.data_zakonczenia)
    );

    if (relatedAssignmentsInPlan.length > 0) {
      const isOnSameDay = relatedAssignmentsInPlan.some(p => p.day === assignment.day);
      if (isOnSameDay) {
        score += 200; // Duży bonus za umieszczenie w tym samym dniu

        // Dodatkowy bonus za bycie blisko siebie (sąsiadowanie z przerwą lub bez)
        relatedAssignmentsInPlan.forEach(placed => {
          if (placed.day === assignment.day) {
            const breakMinutes = (preferences && preferences.studyMode !== 'STAC') ? 8 : 15;
            const placedEnd = placed.start + placed.duration;
            const assignmentEnd = assignment.start + assignment.duration;

            if ((assignment.start >= placedEnd && (assignment.start - placedEnd) <= breakMinutes) || (placed.start >= assignmentEnd && (placed.start - assignmentEnd) <= breakMinutes)) {
              score += 150;
            }
          }
        });
      }
    }
  }

  return score;
};

const canPlace = (assignment, currentPlan, preferences) => {
    const breakMinutes = (preferences && preferences.studyMode !== 'STAC') ? 8 : 15;

    for (const placed of currentPlan) {
        if (placed.day !== assignment.day) continue;

        // Dodatkowa reguła dla 3 roku studiów stacjonarnych:
        // Zajęcia specjalizacyjne nie mogą odbywać się bezpośrednio po sobie (nawet ze standardową przerwą).
        const assignmentSemesters = getSemesterNumbers(assignment.semestr);
        const isThirdYearStac = preferences.studyMode === 'STAC' && (assignmentSemesters.includes('5') || assignmentSemesters.includes('6'));

        if (isThirdYearStac) {
            const isAssignmentSpec = assignment.specjalnosc && assignment.specjalnosc.trim() !== '';
            const placedSemesters = getSemesterNumbers(placed.semestr);
            const isPlacedSpec = placed.specjalnosc && placed.specjalnosc.trim() !== '';

            if (isAssignmentSpec && isPlacedSpec) {
                const haveCommonStudents = (() => {
                    if (!assignment.students || assignment.students.size === 0 || !placed.students || placed.students.size === 0) {
                        return false;
                    }
                    const [smallerSet, largerSet] = assignment.students.size < placed.students.size
                        ? [assignment.students, placed.students]
                        : [placed.students, assignment.students];
                    for (const studentId of smallerSet) {
                        if (largerSet.has(studentId)) return true;
                    }
                    return false;
                })();

                if (haveCommonStudents) {
                    const placedEnd = placed.start + placed.duration;
                    const assignmentEnd = assignment.start + assignment.duration;
                    // Sprawdź, czy zajęcia sąsiadują ze sobą z przerwą równą `breakMinutes`.
                    if (assignment.start === placedEnd + breakMinutes || placed.start === assignmentEnd + breakMinutes) {
                        return false; // Konflikt - zajęcia specjalizacyjne nie mogą być obok siebie.
                    }
                }
            }
        }

        const placedEnd = placed.start + placed.duration;
        const assignmentEnd = assignment.start + assignment.duration;
        const overlap = Math.max(placed.start, assignment.start) < Math.min(placedEnd, assignmentEnd);
        const tooClose = (assignment.start >= placedEnd && assignment.start < placedEnd + breakMinutes) ||
                         (placed.start >= assignmentEnd && placed.start < assignmentEnd + breakMinutes);
        const timeConflict = overlap || tooClose;

        if (timeConflict) {
            // Ograniczenie dla niestacjonarnych: zajęcia praktyczne nie mogą być obok siebie
            if (preferences && preferences.studyMode !== 'STAC') {
                const isPractical = (item) => /^(lab|ćwic|cwic|proj)/i.test(item.type || '');

                if (isPractical(assignment) && isPractical(placed)) {
                    const haveCommonStudents = (() => {
                        if (assignment.students?.size > 0 && placed.students?.size > 0) {
                            const [smallerSet, largerSet] = assignment.students.size < placed.students.size
                                ? [assignment.students, placed.students]
                                : [placed.students, assignment.students];
                            for (const studentId of smallerSet) {
                                if (largerSet.has(studentId)) return true;
                            }
                        }
                        return false;
                    })();

                    if (haveCommonStudents) return false;
                }
            }

            // Konflikt wykładowcy
            if (placed.lecturerId != null && placed.lecturerId === assignment.lecturerId) {
                return false;
            }

            // Konflikt sali
            if (placed.roomId != null && placed.roomId === assignment.roomId) {
                return false;
            }

            // Konflikt studentów (zapisy indywidualne)
            if (assignment.students?.size > 0 && placed.students?.size > 0) {
                const [smallerSet, largerSet] = assignment.students.size < placed.students.size
                    ? [assignment.students, placed.students]
                    : [placed.students, assignment.students];
                
                for (const studentId of smallerSet) {
                    if (largerSet.has(studentId)) {
                        return false; // Znaleziono konflikt studenta
                    }
                }
            }

            // Konflikt na poziomie semestru (wykład vs cokolwiek)
            const assignmentSemesters = getSemesterNumbers(assignment.semestr);
            const placedSemesters = getSemesterNumbers(placed.semestr);
            const semestersIntersection = placedSemesters.filter(s => assignmentSemesters.includes(s));

            if (semestersIntersection.length > 0) {
                const assignmentIsLecture = isLectureType(assignment);
                const placedIsLecture = isLectureType(placed);
                // Jeśli którekolwiek z zajęć jest wykładem, to jest konflikt dla całego semestru
                if (assignmentIsLecture || placedIsLecture) {
                    return false;
                }
            }
        }
    }
    return true;
};

const calculatePlanStats = (plan, items, preferences) => {
      // Ograniczenia twarde: % studentów bez konfliktów w planie.
      const allStudents = new Set();
      const studentSchedulesInPlan = {};
      let totalStudentAssignments = 0;
      plan.forEach(assignment => {
        if (assignment.students) {
          assignment.students.forEach(studentId => {
            allStudents.add(studentId);
            if (!studentSchedulesInPlan[studentId]) {
              studentSchedulesInPlan[studentId] = [];
            }
            studentSchedulesInPlan[studentId].push(assignment);
            totalStudentAssignments++;
          });
        }
      });

      const studentsWithConflicts = new Set();
      // Zlicza unikalne pary student-zajęcia, które są w konflikcie
      const conflictingStudentAssignments = new Set();

      for (const studentId in studentSchedulesInPlan) {
        const schedule = studentSchedulesInPlan[studentId];
        if (schedule.length < 2) continue;

        for (let i = 0; i < schedule.length; i++) {
          for (let j = i + 1; j < schedule.length; j++) {
            const a1 = schedule[i];
            const a2 = schedule[j];

            if (a1.day !== a2.day) continue;

            const end1 = a1.start + a1.duration;
            const end2 = a2.start + a2.duration;
            if (Math.max(a1.start, a2.start) < Math.min(end1, end2)) {
              // Znaleziono konflikt dla tego studenta
              studentsWithConflicts.add(studentId);

              // Dodaj oba wystąpienia (student, zajęcia) do zbioru konfliktów
              conflictingStudentAssignments.add(`${studentId}-${a1.courseId}`);
              conflictingStudentAssignments.add(`${studentId}-${a2.courseId}`);
            }
          }
        }
      }

      const totalHardConflicts = conflictingStudentAssignments.size;
      const hardOkCount = totalStudentAssignments - totalHardConflicts;

      const stats = {
          hard: { ok: hardOkCount, total: totalStudentAssignments },
          soft: { ok: 0, total: 0 },
          prefs: { ok: 0, total: 0 },
          studentConflicts: { count: studentsWithConflicts.size, totalStudents: allStudents.size },
      };
  
      // Soft: Late hours
      if (preferences.latePreference > 0) {
          stats.soft.total += plan.length;
          plan.forEach(assignment => {
              const hourIndex = assignment.start / 60;
              if (hourIndex < 17) { // Not late is before 5 PM
                  stats.soft.ok++;
              }
          });
      }
  
      // Soft: Windows
      if (preferences.windowPreference > 0) {
          for (const day of weekdays) {
              const dayAssignments = plan.filter(item => item.day === day).sort((a, b) => a.start - b.start);
              if (dayAssignments.length > 1) {
                  stats.soft.total += dayAssignments.length - 1;
                  for (let i = 0; i < dayAssignments.length - 1; i++) {
                      const current = dayAssignments[i];
                      const next = dayAssignments[i+1];
                      if ((current.start + current.duration) === next.start) {
                          stats.soft.ok++;
                      }
                  }
              }
          }
      }
  
      // Prefs: Preferred days
      if (preferences.preferredLecturerDays && preferences.preferredLecturerDays.length > 0) {
          stats.prefs.total += plan.length;
          plan.forEach(assignment => {
              if (preferences.preferredLecturerDays.includes(assignment.day)) {
                  stats.prefs.ok++;
              }
          });
      }
  
      // Prefs: Preferred start time
      items.forEach(originalItem => {
          if (originalItem.preferredStart != null) {
              stats.prefs.total++;
              const placedAssignment = plan.find(p => p.courseId === originalItem.id);
              if (placedAssignment && placedAssignment.start === originalItem.preferredStart) {
                  stats.prefs.ok++;
              }
          }
      });
  
      // Prefs: Time-slot specific preferences (penalties)
      if (preferences.lecturerPreferences && preferences.timeAndDayToSlotId) {
        plan.forEach(assignment => {
          const lecturerId = assignment.lecturerId;
          if (!lecturerId) return;

          const lecturerPrefs = preferences.lecturerPreferences[lecturerId];
          const daySlots = preferences.timeAndDayToSlotId[assignment.day];

          if (lecturerPrefs && daySlots) {
            const slotId = daySlots[assignment.start];
            if (slotId != null) {
              stats.prefs.total++;
              const penalty = Number(lecturerPrefs[slotId]) || 0;
              if (penalty === 0) {
                stats.prefs.ok++;
              }
            }
          }
        });
      }

      const percentages = {
          hardOkPct: stats.hard.total > 0 ? Math.round((stats.hard.ok / stats.hard.total) * 100) : 100,
          softOkPct: stats.soft.total > 0 ? Math.max(0, Math.round((stats.soft.ok / stats.soft.total) * 100)) : 100,
          preferredOkPct: stats.prefs.total > 0 ? Math.round((stats.prefs.ok / stats.prefs.total) * 100) : 100,
      };
  
      return { ...stats, ...percentages };
};

const solveSchedule = (items, allowedDays, allowedSlotsByDay, preferences, availabilityByLecturerId = {}, allowedRoomIds = [], roomNamesMap = {}, endMinutes) => { // eslint-disable-line no-unused-vars
      const plan = [];
      const unscheduled = [];
      const dayUsage = Object.fromEntries(weekdays.map((d) => [d, 0]));
      const morningStartHourUsage = { 8: 0, 9: 0, 10: 0, 11: 0 };
      const fridayStartNST = 15 * 60 + 30; // 15:30

      for (const item of items) {
        let best = null;
        for (const day of allowedDays) {
          const daySlots = allowedSlotsByDay[day] || [];
          if (daySlots.length === 0) continue;

          for (const start of daySlots) {
            // Ograniczenie dla niestacjonarnych w piątek
            if (preferences.studyMode !== 'STAC' && day === 'Piatek' && start < fridayStartNST) {
              continue;
            }

            const lecturerAvailability = availabilityByLecturerId?.[item.lecturerId];
            if (lecturerAvailability) {
                const itemEnd = start + item.duration;
                if (lecturerAvailability.explicit) {
                    // Tryb "whitelist": wykładowca jest dostępny tylko w jawnie zdefiniowanych slotach
                    let isAvailableDuringItem = true;
                    for (let t = start; t < itemEnd; t += 15) {
                        const key = `${day}|${t}`;
                        if (lecturerAvailability.slots[key] !== true) {
                            isAvailableDuringItem = false;
                            break;
                        }
                    }
                    if (!isAvailableDuringItem) continue;
                } else {
                    // Tryb "blacklist": wykładowca jest dostępny, chyba że slot jest jawnie zablokowany
                    let isBlockedDuringItem = false;
                    for (let t = start; t < itemEnd; t += 15) {
                        const key = `${day}|${t}`;
                        if (lecturerAvailability.slots[key] === false) {
                            isBlockedDuringItem = true;
                            break;
                        }
                    }
                    if (isBlockedDuringItem) continue;
                }
            }

            const roomsToTry = allowedRoomIds && allowedRoomIds.length ? allowedRoomIds : [null];
            for (const roomId of roomsToTry) {
              if (item.roomId != null && item.roomId !== roomId) continue;
              const assignment = {
                courseId: item.id,
                subjectId: item.subjectId,
                name: item.name, 
                lecturer: item.lecturer,
                lecturerId: item.lecturerId,
                duration: item.duration,
                type: item.type,
                semestr: item.semestr,
                preferredStart: item.preferredStart,
                day,
                start,
                roomId,
                room: roomId != null ? (roomNamesMap[roomId]) || `Sala ${roomId}` : null,
                group: item.group,
                students: item.students,
                data_rozpoczecia: item.data_rozpoczecia,
                data_zakonczenia: item.data_zakonczenia,
              };

              if (start + item.duration > endMinutes) continue;
              if (!canPlace(assignment, plan, preferences)) continue;

                const score = scorePlacement(assignment, plan, preferences, dayUsage, morningStartHourUsage);
                if (!best || score > best.score) {
                  best = { assignment, score };
                }
            }
          }
        }

        if (best) {
          plan.push(best.assignment);
          dayUsage[best.assignment.day] += 1;
          if (preferences.studyMode === 'STAC') {
            const startHour = Math.floor(best.assignment.start / 60);
            if (morningStartHourUsage.hasOwnProperty(startHour)) {
              morningStartHourUsage[startHour]++;
            }
          }
        } else {
          unscheduled.push({
            id: item.id,
            name: item.name,
            type: item.type,
            lecturer: item.lecturer,
          });
        }
      }

      plan.sort((a, b) => weekdays.indexOf(a.day) - weekdays.indexOf(b.day) || a.start - b.start);
      return { plan, unscheduled };
};

async function generateAndSavePlan(options, pool) {
  let client;
  try {
    let {
      selectedDays = [],
      preferredLecturerDays = [],
      selectedSubjectIds = [],
      selectedLecturerIds = [],
      selectedRoomIds = [],
      selectedSemesters: incomingSemesters = [],
      lecturerPreferences = {},
      windowPreference = 50,
      latePreference = 50,
      spreadPreference = 50,
      studyMode = 'STAC',
      randomize,
      maxHour,
    } = options;

    const selectedSemesters = Array.isArray(incomingSemesters) && incomingSemesters.length > 0
      ? incomingSemesters
      : (Array.isArray(options?.effectiveSelectedSemesters) ? options.effectiveSelectedSemesters : []);

    const defaultDaysForMode = studyMode === 'STAC'
      ? ['Poniedzialek', 'Wtorek', 'Sroda', 'Czwartek', 'Piatek']
      : ['Piatek', 'Sobota', 'Niedziela'];

    const allowedDays = Array.isArray(selectedDays) && selectedDays.length > 0
      ? selectedDays.map(normalizeDay).filter((day) => weekdays.includes(day))
      : defaultDaysForMode;
    const preferredDays = Array.isArray(preferredLecturerDays)
      ? preferredLecturerDays.map(normalizeDay).filter((day) => weekdays.includes(day))
      : [];
    const subjectIds = toNumericIds(selectedSubjectIds);
    const lecturerIds = toNumericIds(selectedLecturerIds);
    const roomIds = toNumericIds(selectedRoomIds);

    const parsedSemesterFilters = selectedSemesters.map(s => {
        const [semestr, tryb, specjalnosc] = typeof s === 'string' ? s.split('|') : [null, null, null];
        const semesterNumbers = getSemesterNumbers(semestr);
        return {
            semestrs: semesterNumbers,
            tryb: tryb || null,
            specjalnosc: specjalnosc || null
        };
    }).filter(f => Array.isArray(f.semestrs) && f.semestrs.length > 0);

    const startMinutes = 8 * 60;
    const endMinutes = (maxHour ? Number(maxHour) : 21) * 60;

    const slotsResult = await pool.query('SELECT id_slot, day_of_week, start_time FROM slots');
    const allDbSlots = slotsResult.rows;

    const timeAndDayToSlotId = {};
    allDbSlots.forEach(slot => {
        if (!slot || !slot.day_of_week || !slot.start_time) return;
        const day = normalizeDay(slot.day_of_week);
        const startMins = parseTime(slot.start_time);

        if (day && startMins != null) {
            if (!timeAndDayToSlotId[day]) {
                timeAndDayToSlotId[day] = {};
            }
            timeAndDayToSlotId[day][startMins] = slot.id_slot;
        }
    });

    const allowedSlotsByDay = {};
    for (const day of allowedDays) {
        allowedSlotsByDay[day] = buildSlots(startMinutes, endMinutes, 15);
    }

    let finalRoomIds = roomIds;
    if (finalRoomIds.length === 0) {
      const roomsResult = await pool.query('SELECT id_sala FROM sala');
      finalRoomIds = roomsResult.rows.map(r => r.id_sala);
    }
    if (allowedDays.length === 0) {
      allowedDays.push(...weekdays);
    }

    if (Object.keys(allowedSlotsByDay).length === 0) {
      const err = new Error('Brak wybranych dni, dla których można by wygenerować sloty.');
      err.isUserInputError = true;
      throw err;
    }

    const allResults = {};
    let roomNamesMap = {};
    const availabilityByLecturerId = {};
    const loadLecturerAvailability = async (lecturerIdList) => {
      const uniqueIds = [...new Set((lecturerIdList || []).map((id) => Number(id)).filter((id) => Number.isInteger(id)))];
      if (uniqueIds.length === 0) return;

      // Krok 1: Pobierz ustrukturyzowaną dostępność. To definiuje "bazę" i flagę "explicit".
      const structuredRes = await pool.query(
        'SELECT wykladowca_id, availability FROM wykladowca_availability WHERE wykladowca_id = ANY($1::int[])',
        [uniqueIds]
      );

      const lecturersWithExplicitAvailability = new Set();
      structuredRes.rows.forEach(row => {
        const lecturerId = row.wykladowca_id;
        lecturersWithExplicitAvailability.add(lecturerId);
        const structuredData = row.availability;

        const availabilityMap = { explicit: true, slots: {} };
        
        if (structuredData && typeof structuredData === 'object') {
            Object.entries(structuredData).forEach(([day, dayCfg]) => {
                if (!dayCfg || typeof dayCfg !== 'object' || !dayCfg.enabled) return;
                const dayKey = normalizeDay(day);
                if (!dayKey) return;

                const segments = Array.isArray(dayCfg.segments) ? dayCfg.segments : [];
                segments.forEach((segment) => {
                    if (!segment || !segment.start || !segment.end) return;
                    const startMin = parseTime(segment.start);
                    const endMin = parseTime(segment.end);
                    if (startMin == null || endMin == null || endMin <= startMin) return;

                    for (let t = startMin; t < endMin; t += 15) {
                        availabilityMap.slots[`${dayKey}|${t}`] = true;
                    }
                });
            });
        }
        availabilityByLecturerId[lecturerId] = availabilityMap;
      });

      // Krok 2: Dla wykładowców BEZ jawnej dostępności, utwórz wpis niejawny.
      uniqueIds.forEach(id => {
          if (!lecturersWithExplicitAvailability.has(id)) {
              availabilityByLecturerId[id] = { explicit: false, slots: {} };
          }
      });

      // Krok 3: Zastosuj nadpisania ze starej tabeli `dostepnosc_wykladowcy`.
      const perSlotRes = await pool.query(
        `SELECT d.wykladowca_id, d.czy_dostepny, s.day_of_week, s.start_time 
         FROM dostepnosc_wykladowcy d 
         JOIN slots s ON d.slot_id = s.id_slot 
         WHERE d.wykladowca_id = ANY($1::int[])`,
        [uniqueIds]
      );

      perSlotRes.rows.forEach((row) => {
        const lecturerId = row.wykladowca_id;
        // Ta logika jest bezpieczna, bo Krok 2 zapewnia, że wpis istnieje.
        const dayKey = normalizeDay(row.day_of_week);
        const timeMin = parseTime(row.start_time);
        if (dayKey && timeMin != null) {
          availabilityByLecturerId[lecturerId].slots[`${dayKey}|${timeMin}`] = row.czy_dostepny;
        }
      });
    };

    const classesResult = await pool.query(
      `SELECT z.idzajecia, z.czas, z.typ AS zajecia_typ, z.sala_id, z.data_rozpoczecia, z.data_zakonczenia, p.specjalnosc,
              p.idprzedmiotu, p.nazwa, p.semestr, p.ilosc_godz, p.tryb, z.dozwolone_dni,
              z.grupa,
              COALESCE(z.wykladowca_id, p.wykladowca_id) AS wykladowca_id,
              COALESCE(w.imie || ' ' || w.nazwisko, 'Brak wykładowcy') AS lecturer,
              array_agg(gd.nazwa) FILTER (WHERE gd.nazwa IS NOT NULL) as grupy
       FROM zajecia z
       JOIN przedmiot p ON z.przedmiot_id = p.idprzedmiotu
       LEFT JOIN wykladowca w ON COALESCE(z.wykladowca_id, p.wykladowca_id) = w.idwykladowca
       LEFT JOIN zajecia_grupy zg ON z.idzajecia = zg.zajecia_id
       LEFT JOIN grupy_dziekanskie gd ON zg.grupa_id = gd.id_grupy
       GROUP BY z.idzajecia, p.idprzedmiotu, w.imie, w.nazwisko, p.specjalnosc
       ORDER BY z.idzajecia`
    );

    const subjectsResult = await pool.query(
      `SELECT p.idprzedmiotu, p.nazwa, p.typ, p.wykladowca_id, p.ilosc_godz, p.semestr, p.tryb, p.specjalnosc,
              COALESCE(w.imie || ' ' || w.nazwisko, 'Brak wykładowcy') AS lecturer
       FROM przedmiot p
       LEFT JOIN wykladowca w ON p.wykladowca_id = w.idwykladowca
       ORDER BY p.idprzedmiotu`
    );

    const transformedClasses = classesResult.rows;
    const transformedSubjects = subjectsResult.rows;

    const uniqueSemesterSelections = [...new Set(selectedSemesters)];

    if (uniqueSemesterSelections.length === 0) {
      const err = new Error('Nie wybrano żadnego semestru.');
      err.isUserInputError = true;
      throw err;
    }

    if (finalRoomIds.length > 0) {
      const roomsResult = await pool.query(
        'SELECT id_sala, nazwa FROM sala WHERE id_sala = ANY($1::int[])',
        [finalRoomIds]
      );
      roomsResult.rows.forEach(r => { roomNamesMap[r.id_sala] = r.nazwa; });
    }

    const generationPreferences = {
      preferredLecturerDays: preferredDays,
      windowPreference: Number(windowPreference) || 50,
      latePreference: Number(latePreference) || 50,
      spreadPreference: Number(spreadPreference) || 50,
      lecturerPreferences,
      timeAndDayToSlotId,
      studyMode: studyMode,
    };

    client = await pool.connect();
    await client.query('BEGIN');

    const { opis, wygenerowany_przez } = options;
    const planResult = await client.query(
      `INSERT INTO plan (data_utworzenia, opis, wygenerowany_przez)
       VALUES (CURRENT_TIMESTAMP, $1, $2)
       RETURNING id_plan`,
      [opis || 'Plan wygenerowany przez planistę', wygenerowany_przez || null]
    );
    const planId = planResult.rows[0].id_plan;

    const allFilterFn = (row) => {
        const subjectMatches = subjectIds.length === 0 || subjectIds.includes(row.idprzedmiotu);
        const lecturerMatches = lecturerIds.length === 0 || lecturerIds.includes(row.wykladowca_id);
        if (!subjectMatches || !lecturerMatches) return false;

        if (parsedSemesterFilters.length === 0) {
            return true;
        }

        return parsedSemesterFilters.some(filter => {
            let rowSemNums = getSemesterNumbers(row.semestr);

            // Rozszerz semestr '3' (rok) na semestry '5' i '6' do celów filtrowania.
            if (rowSemNums.length === 1 && rowSemNums[0] === '3') {
                rowSemNums = ['5', '6'];
            }

            if (!rowSemNums.some(sem => filter.semestrs.includes(sem))) return false;

            const rowMode = (row.tryb || 'STAC').toUpperCase();
            const filterMode = (filter.tryb || '').toUpperCase();
            const trybMatch = !filterMode || rowMode.startsWith(filterMode) || filterMode.startsWith(rowMode);
            if (!trybMatch) return false;

            const rowSpec = row.specjalnosc || '';
            if (filter.specjalnosc) {
                // Filtr ze specjalizacją: dopasuj przedmioty z tej specjalizacji LUB przedmioty ogólne.
                if (rowSpec !== '' && rowSpec !== filter.specjalnosc) {
                    return false;
                }
            } else {
                // Filtr ogólny (bez specjalizacji): dopasuj TYLKO przedmioty ogólne.
                if (rowSpec !== '') {
                    return false;
                }
            }
            return true;
        });
    };

    const classesFromDb = transformedClasses.filter(allFilterFn);
    const subjectsFromDb = transformedSubjects.filter(allFilterFn);

    const fallbackFilterFn = (row) => {
        const subjectMatches = subjectIds.length === 0 || subjectIds.includes(row.idprzedmiotu);
        const lecturerMatches = lecturerIds.length === 0 || lecturerIds.includes(row.wykladowca_id);
        return subjectMatches && lecturerMatches;
    };

    const finalClassesFromDb = classesFromDb.length > 0 ? classesFromDb : transformedClasses.filter(fallbackFilterFn);
    const finalSubjectsFromDb = subjectsFromDb.length > 0 ? subjectsFromDb : transformedSubjects.filter(fallbackFilterFn);
    
    const scheduledClassSubjectIds = new Set(finalClassesFromDb.map(c => c.idprzedmiotu));
    const subjectsThatNeedZajecia = finalSubjectsFromDb.filter(s => !scheduledClassSubjectIds.has(s.idprzedmiotu));
    
    let allSchedulableThings = [...finalClassesFromDb];

    if (subjectsThatNeedZajecia.length > 0) {
      const newZajeciaRows = [];
      for (const subject of subjectsThatNeedZajecia) {
        const result = await client.query(
          `INSERT INTO zajecia (przedmiot_id, wykladowca_id, typ, czas)
           VALUES ($1, $2, $3, NULL)
           RETURNING *`,
          [subject.idprzedmiotu, subject.wykladowca_id, subject.typ]
        );
        const newZajecia = result.rows[0];
        
        const fullNewRow = {
          ...subject,
          ...newZajecia,
          zajecia_typ: newZajecia.typ,
          grupy: [],
        };
        newZajeciaRows.push(fullNewRow);
      }
      allSchedulableThings.push(...newZajeciaRows);
    }

    const lecturerIdsToLoad = lecturerIds.length > 0
      ? lecturerIds
      : [...new Set(allSchedulableThings.map((item) => item.wykladowca_id).filter((id) => id != null))];
    await loadLecturerAvailability(lecturerIdsToLoad);

    if (allSchedulableThings.length === 0) {
      const err = new Error('Brak zajęć lub przedmiotów pasujących do wybranych kryteriów.');
      err.isUserInputError = true;
      throw err;
    }

    let allItems = buildItemsFromRows(allSchedulableThings);

    const zajeciaIds = allItems.map(it => it.id).filter(id => id != null);
    const enrollmentsByZajeciaId = {};
    if (zajeciaIds.length > 0) {
      const enrollmentsRes = await pool.query('SELECT zajecia_id, student_id FROM grupa WHERE zajecia_id = ANY($1::int[])', [zajeciaIds]);
      for (const row of enrollmentsRes.rows) {
        if (!enrollmentsByZajeciaId[row.zajecia_id]) {
          enrollmentsByZajeciaId[row.zajecia_id] = new Set();
        }
        enrollmentsByZajeciaId[row.zajecia_id].add(row.student_id);
      }
    }
    allItems = allItems.map(item => ({ ...item, students: enrollmentsByZajeciaId[item.id] || new Set() }));

    const studentsByGroup = new Map();
    allItems.forEach(item => {
      if (!isLectureType(item)) {
        const semNums = getSemesterNumbers(item.semestr);
        const spec = item.specjalnosc || '';
        semNums.forEach(sem => {
          const key = `${sem}|${spec}`;
          if (!studentsByGroup.has(key)) studentsByGroup.set(key, new Set());
          item.students.forEach(studentId => studentsByGroup.get(key).add(studentId));
        });
      }
    });

    allItems = allItems.map(item => {
      if (isLectureType(item)) {
        const semNums = getSemesterNumbers(item.semestr);
        const lectureSpec = item.specjalnosc || '';
        const lectureStudents = new Set();
        semNums.forEach(sem => {
          if (lectureSpec) {
            const specKey = `${sem}|${lectureSpec}`;
            const generalKey = `${sem}|`;
            if (studentsByGroup.has(specKey)) studentsByGroup.get(specKey).forEach(sid => lectureStudents.add(sid));
            if (studentsByGroup.has(generalKey)) studentsByGroup.get(generalKey).forEach(sid => lectureStudents.add(sid));
          } else {
            studentsByGroup.forEach((studentSet, key) => {
              if (key.startsWith(`${sem}|`)) studentSet.forEach(sid => lectureStudents.add(sid));
            });
          }
        });
        item.students.forEach(sid => lectureStudents.add(sid));
        return { ...item, students: lectureStudents };
      }
      return item;
    });

    if (randomize) {
      allItems = shuffleArray(allItems);
    } else {
      allItems.sort((a, b) => b.duration - a.duration || a.name.localeCompare(b.name));
    }

    const { plan: bigRawPlan, unscheduled: bigUnscheduled } = solveSchedule(
      allItems, allowedDays, allowedSlotsByDay, generationPreferences, availabilityByLecturerId, finalRoomIds, roomNamesMap, endMinutes
    );

    if (bigRawPlan && bigRawPlan.length > 0) {
      const values = [];
      const placeholders = [];
      let idx = 1;
      for (const entry of bigRawPlan) {
        const startTimeStr = formatTime(entry.start);
        const endTimeStr = formatTime(entry.start + entry.duration);

        values.push(planId, entry.roomId, entry.courseId, entry.day, startTimeStr, endTimeStr);
        placeholders.push(`($${idx}, $${idx+1}, $${idx+2}, $${idx+3}, $${idx+4}, $${idx+5})`);
        idx += 6;
      }

      if (placeholders.length > 0) {
        const query = `
          INSERT INTO plan_zajec (plan_id, sala_id, zajecia_id, day_of_week, start_time, end_time)
          VALUES ${placeholders.join(', ')}
        `;
        await client.query(query, values);
      }
    }

    for (const selection of uniqueSemesterSelections) {
      const [semestrNum, tryb, specjalnosc] = selection.split('|');
      const planLabel = `${semestrNum}|${specjalnosc || 'Ogólne'}|${tryb || 'STAC'}`;

      const selectionSemesters = getSemesterNumbers(semestrNum);
      const selectionItems = allItems.filter(item => {
          let itemSemesters = getSemesterNumbers(item.semestr);

          // Rozszerz semestr '3' (rok) na semestry '5' i '6', aby poprawnie podzielić wyniki.
          if (itemSemesters.length === 1 && itemSemesters[0] === '3') {
              itemSemesters = ['5', '6'];
          }

          const itemMatchesSemester = selectionSemesters.length > 0
            ? selectionSemesters.some(num => itemSemesters.includes(num))
            : false;
          const itemSpec = item.specjalnosc || '';
          let itemMatchesSpec = false;
          if (specjalnosc) {
              itemMatchesSpec = itemSpec === specjalnosc || itemSpec === '';
          } else {
              itemMatchesSpec = itemSpec === '';
          }
          return itemMatchesSemester && itemMatchesSpec;
      });
      
      const selectionItemIds = new Set(selectionItems.map(it => it.id));

      const selectionPlanPart = bigRawPlan.filter(assignment => selectionItemIds.has(assignment.courseId));
      const selectionUnscheduledPart = bigUnscheduled.filter(item => selectionItemIds.has(item.id));
      
      if (selectionItems.length === 0 || (selectionPlanPart.length === 0 && selectionUnscheduledPart.length === 0)) {
        continue;
      }

      const stats = calculatePlanStats(selectionPlanPart, selectionItems, { ...generationPreferences, studyMode: tryb || studyMode });

      const plan = selectionPlanPart.map((assignment) => ({
        day: dayLabels[assignment.day] || assignment.day,
        time: `${formatTime(assignment.start)} - ${formatTime(assignment.start + assignment.duration)}`,
        name: assignment.name,
        lecturer: assignment.lecturer,
        room: assignment.room,
        roomId: assignment.roomId,
        type: assignment.type,
        duration: formatDuration(assignment.duration),
        group: assignment.group,
        data_rozpoczecia: assignment.data_rozpoczecia,
        data_zakonczenia: assignment.data_zakonczenia,
      }));

      allResults[planLabel] = { plan, unscheduled: selectionUnscheduledPart, stats };
    }

    const multiSemesterItems = allItems.filter(item => getSemesterNumbers(item.semestr).length > 1);
    if (multiSemesterItems.length > 0) {
        const multiSemesterItemIds = new Set(multiSemesterItems.map(it => it.id));
        const planPart = bigRawPlan.filter(assignment => multiSemesterItemIds.has(assignment.courseId));
        const unscheduledPart = bigUnscheduled.filter(item => multiSemesterItemIds.has(item.id));
        
        if (planPart.length > 0 || unscheduledPart.length > 0) {
            const stats = calculatePlanStats(planPart, multiSemesterItems, generationPreferences);

            const plan = planPart.map((assignment) => ({
                day: dayLabels[assignment.day] || assignment.day,
                time: `${formatTime(assignment.start)} - ${formatTime(assignment.start + assignment.duration)}`,
                name: assignment.name,
                lecturer: assignment.lecturer,
                room: assignment.room,
                roomId: assignment.roomId,
                type: assignment.type,
                duration: formatDuration(assignment.duration),
                group: assignment.group,
                data_rozpoczecia: assignment.data_rozpoczecia,
                data_zakonczenia: assignment.data_zakonczenia,
            }));

            allResults['Przedmioty wielosemestralne'] = { plan, unscheduled: unscheduledPart, stats };
        }
    }

    const aggregatedStats = Object.values(allResults).reduce((acc, specResult) => {
      if (!specResult.stats) return acc;
      ['hard', 'soft', 'prefs'].forEach(key => {
        if (specResult.stats[key]) {
          if (!acc[key]) acc[key] = { ok: 0, total: 0 };
          acc[key].ok += specResult.stats[key].ok || 0;
          acc[key].total += specResult.stats[key].total || 0;
        }
      });
      return acc;
    }, {});

    await client.query(
      `INSERT INTO raport (plan_id_fk, zawartosc)
       VALUES ($1, $2)`,
      [planId, JSON.stringify({ results: allResults, unscheduled: bigUnscheduled, stats: aggregatedStats })]
    );

    await client.query('COMMIT');

    return allResults;
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (rollbackErr) {}
    }
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

module.exports = {
    generateAndSavePlan,
    scorePlacement,
    canPlace,
    solveSchedule,
    calculatePlanStats,
};