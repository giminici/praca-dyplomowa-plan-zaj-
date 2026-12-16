

/**
 * @typedef {Object} Slot
 * @property {number} id - id_slot
 * @property {string} dayOfWeek - dzień tygodnia
 * @property {string} startTime - godzina rozpoczęcia
 * @property {string} endTime - godzina zakończenia
 */

/**
 * @typedef {Object} Room
 * @property {number} id - id_sale
 * @property {string} name - nazwa sali
 * @property {number|null} [capacity] - maksymalna liczba studentów
 */

/**
 * Pojedyncze zajęcia do zaplanowania (z bazy)
 * @typedef {Object} ZajeciaInput
 * @property {number} id - idzajecia
 * @property {number} przedmiot_id - id przedmiotu
 * @property {number} wykladowca_id - id prowadzącego (z przedmiotu)
 * @property {number} grupa_id - id grupy dziekańskiej (z zajecia_grupy)
 * @property {number} [roomId] - sala wymagana dla zajęć, jeśli została wskazana
 * @property {number} [studentCount] - liczba studentów zapisanych na zajęcia
 * @property {(number|string)[]} [student_ids] - identyfikatory studentów zapisanych na zajęcia
 * @property {string[]} [student_group_ids] - identyfikatory grup studentów w obrębie semestru, trybu i specjalności
 * @property {string} typ - typ zajęć (np. "wykład")
 * @property {string} czas - czas trwania (TIME) – na razie ignorujemy
 * @property {number|null} [tydzien_od] - pierwszy tydzień semestru, w którym odbywają się zajęcia
 * @property {number|null} [tydzien_do] - ostatni tydzień semestru, w którym odbywają się zajęcia
 * @property {'co_tydzien'|'co_2_tygodnie'} [cykl_tygodniowy] - częstotliwość wystąpień
 * @property {string|null} [data_rozpoczecia] - początek okresu zajęć
 * @property {string|null} [data_zakonczenia] - koniec okresu zajęć
 */

/**
 * Główne dane wejściowe dla solvera (wersja z zajęciami)
 * @typedef {Object} SchedulerInput
 * @property {ZajeciaInput[]} zajecia - lista wszystkich zajęć do zaplanowania
 * @property {Slot[]} slots - lista dostępnych slotów
 * @property {Room[]} rooms - lista sal
 * @property {Object.<number, Object.<number, boolean>>} availability - dostępność: [wykladowca_id][slot_id] -> boolean (false = niedostępny)
 * @property {Object.<number, Object.<number, number>>} preferences - kary: [wykladowca_id][slot_id] -> liczba (im wyższa tym gorszy slot)
 * @property {{firstId: number, secondId: number}[]} [occurrencePairs] - pary zajęć, które występują w tych samych tygodniach
 * @property {{firstId: number, secondId: number}[]} [groupingPairs] - praktyczne zajęcia naprzemienne, które mają być planowane w tym samym slocie i sali
 * @property {{lessonId: number, day: string, start: number, end: number, segments?: {start: number, end: number}[], minimumBreakMinutes?: number}[]} [externalConflicts] - stałe rezerwacje prowadzących z innych planów
 * @property {{firstId: number, secondId: number, segmentsByDay: Object.<string, {start: number, end: number}[]>, minutes: number}[]} [minimumBreakPairs] - minimalna przerwa między zajęciami w tym samym zgłoszonym segmencie dostępności
 * @property {{lessonId: number, slotId: number, roomId: number}[]} [solutionHint] - przypisania heurystyki używane jako podpowiedź startowa dla CP-SAT
 * @property {{preferredDays?: string[], preferredDayPenalty?: number, preferredStartWeight?: number, latePreference?: number, maxWindowMinutes?: number}} [softConstraints] - preferencje i maksymalna przerwa w planie grupy/studentów
 * @property {number} [maxTimeSeconds] - limit rozwiązania CP-SAT w sekundach (maksymalnie 50)
 */

/**
 * Pojedynczy wpis w planie (do zapisu w Plan_zajec)
 * @typedef {Object} PlanEntry
 * @property {number} zajecia_id - idzajecia
 * @property {number} sala_id - id_sale
 * @property {number} slot_id - id_slot
 * @property {string} day_of_week - dzień tygodnia (dla czytelności)
 * @property {string} time_day - godzina startu (dla czytelności)
 */

/**
 * Zawartość raportu (JSON)
 * @typedef {Object} ReportContent
 * @property {string} status - status rozwiązania (OPTIMAL, FEASIBLE, INFEASIBLE, UNKNOWN)
 * @property {number} totalZajecia - liczba wszystkich zajęć
 * @property {number} plannedEntries - liczba zaplanowanych (powinna równać się totalZajecia)
 * @property {number|null} unscheduledLessons - liczba niezaplanowanych zajęć
 * @property {number|null} unscheduledPenalty - łączna kara za niezaplanowane zajęcia
 * @property {number} unscheduledPenaltyPerLesson - kara za jedno niezaplanowane zajęcia
 * @property {{lecturerPreferencePenalty: number, preferredStartPenalty: number, preferredDayPenalty: number, lateHourPenalty: number, groupingBonus: number, adjacencyBonus: number, unscheduledPenalty: number, total: number}|null} objectiveBreakdown - rozbicie kar i premii składających się na funkcję celu
 * @property {number|null} objectiveValue - wartość minimalizowanej funkcji celu (kary i nagrody za spełnienie ograniczeń miękkich)
 * @property {number|null} solverObjectiveValue - surowa wartość zwrócona przez CP-SAT przed oceną wybranego wariantu
 * @property {string} solverObjectiveSource - źródło surowej wartości funkcji celu
 * @property {number} solveTimeSeconds - czas rozwiązania (jeśli dostępny)
 */

/**
 * Wynik solvera
 * @typedef {Object} SchedulerOutput
 * @property {string} status - status rozwiązania
 * @property {PlanEntry[]} planEntries - lista zaplanowanych przypisań
 * @property {Object} report
 * @property {string} report.zawartosc - JSON.stringify(ReportContent)
 */
