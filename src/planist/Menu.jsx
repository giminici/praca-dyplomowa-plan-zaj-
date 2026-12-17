import { useState,useEffect,useRef } from 'react'
import '../App.css'
import Generator from './generator.jsx'
import ViewPlan from './view_plan.jsx'
import GroupCompositionViewer from './GroupCompositionViewer.jsx'
import ScenarioCompare from './ScenarioCompare.jsx'
import WeekendSessions from './WeekendSessions.jsx'
import LecturerAvailability from './LecturerAvailability.jsx'
import PlanGeneration from './PlanGeneration.jsx'
import BrowsePlans from './BrowsePlans.jsx'
import ViewLastPlan from './ViewLastPlan.jsx'
import { apiFetch } from '../api'
import { useBrowserHistoryView } from '../browserNavigation.js'
import {
  getPlannerSemesters,
  parsePlanVariantKey,
  resolvePlanSemester,
  resolvePlanStudyMode,
} from './planFilters.js'
import {
  formatAvailabilityProposalDate,
  getAvailabilityProposalLecturerName,
  getAvailabilityProposalScope,
  summarizeAvailabilityProposal,
} from './availabilityProposalUtils.js'

function Menu({ user, onLogout }) {
  const [activeView, setActiveView] = useBrowserHistoryView('planist')
  const [hasPlanLoaded, setHasPlanLoaded] = useState(false)
  const [fontScale, setFontScale] = useState(100)
  const [contrast, setContrast] = useState(100)
  const [generatedPlan, setGeneratedPlan] = useState({})
  const [planViewKey, setPlanViewKey] = useState(0);
  const [savedPlans, setSavedPlans] = useState([])
  const [initialSemester, setInitialSemester] = useState(null);
  const [studyMode, setStudyMode] = useState('STAC');
  const [userSelectedStudyMode, setUserSelectedStudyMode] = useState(false);
  const userSelectedStudyModeRef = useRef(false);
  const [generationStats, setGenerationStats] = useState(null);
  const [slots, setSlots] = useState([]);
  const [manualPlanId, setManualPlanId] = useState(null);
  const [manualPlanKey, setManualPlanKey] = useState('');
  const [startManualEditing, setStartManualEditing] = useState(false);
  const [showManualSetup, setShowManualSetup] = useState(false);
  const [manualSemester, setManualSemester] = useState(() => sessionStorage.getItem('planist:lastSemesterFilter')?.split('|')[0] || '1');
  const [manualMode, setManualMode] = useState(() => sessionStorage.getItem('planist:lastStudyModeLabel') || 'STAC');
  const [manualSpecialization, setManualSpecialization] = useState(() => (
    (sessionStorage.getItem('planist:lastSemesterFilter')?.split('|')[0] || '1') === '1' ? 'INF' : 'Ogólne'
  ));
  const [manualPlanLoading, setManualPlanLoading] = useState(false);
  const [formStatus, setFormStatus] = useState({ type: '', message: '' });
  const [availabilityProposals, setAvailabilityProposals] = useState([]);
  const [availabilityProposalError, setAvailabilityProposalError] = useState('');
  const [scheduleReviewRequests, setScheduleReviewRequests] = useState([]);
  const [scheduleReviewError, setScheduleReviewError] = useState('');

  const handleLogout = () => {
    if (typeof onLogout === 'function') {
      onLogout()
      return
    }
    window.location.reload()
  }

  const refreshAvailablePlans = async () => {
    const response = await apiFetch('/plan/list');
    if (!response.ok) {
      throw new Error('Nie udało się odświeżyć dostępnych planów.');
    }
    const plans = await response.json();
    setSavedPlans(Array.isArray(plans) ? plans : []);
  };

  const handlePlanGenerated = ({ plan, plans, stats, mode, semester, semesterFilter, studyModeLabel, specializationLabel }) => {
    const nextPlan = plan ?? plans ?? {};
    setGeneratedPlan(nextPlan);
    setGenerationStats(stats);
    const resolvedMode = resolvePlanStudyMode(
      mode ? { studyMode: mode } : nextPlan
    );
    const resolvedSemester = semester || resolvePlanSemester(nextPlan) || semesterFilter || null;
    if (resolvedMode === 'STAC' || resolvedMode === 'NSTAC') {
      setStudyMode(resolvedMode);
      setUserSelectedStudyMode(true);
    }
    setInitialSemester(resolvedSemester);
    setManualPlanId(null);
    setManualPlanKey('');
    setStartManualEditing(false);
    setHasPlanLoaded(true);
    setActiveView('viewPlan');
    if (semesterFilter) {
      sessionStorage.setItem('planist:lastSemesterFilter', semesterFilter);
    }
    if (studyModeLabel) {
      sessionStorage.setItem('planist:lastStudyModeLabel', studyModeLabel);
    }
    if (specializationLabel) {
      sessionStorage.setItem('planist:lastSpecializationLabel', specializationLabel);
    }
    void refreshAvailablePlans().catch((error) => {
      console.error('Błąd odświeżania dostępnych planów:', error);
    });
  };

  const handleStartManualPlan = async () => {
    setManualPlanLoading(true);
    setFormStatus({ type: '', message: '' });
    try {
      const specialization = manualSemester === '1'
        ? manualSpecialization
        : ['5', '6', '8'].includes(manualSemester) && manualSpecialization !== 'Ogólne'
          ? manualSpecialization
          : '';
      const result = await apiFetch('/plan/manual', {
        method: 'POST',
        body: JSON.stringify({ semester: manualSemester, studyMode: manualMode, specialization, createdBy: user?.login || null }),
      });
      void refreshAvailablePlans().catch((error) => {
        console.error('Błąd odświeżania dostępnych planów:', error);
      });
      const key = result.planKey;
      setManualPlanId(result.planId);
      setManualPlanKey(key);
      setStartManualEditing(true);
      setGeneratedPlan(result.plan);
      setGenerationStats(null);
      setStudyMode(manualMode);
      setUserSelectedStudyMode(true);
      setInitialSemester(manualSemester);
      setHasPlanLoaded(true);
      setShowManualSetup(false);
      setActiveView('viewPlan');
    } catch (error) {
      setFormStatus({ type: 'error', message: error.message || 'Nie udało się utworzyć planu ręcznego.' });
    } finally {
      setManualPlanLoading(false);
    }
  };

  const handleManualPlanChange = ({ result, semester, studyMode: nextStudyMode }) => {
    setManualPlanId(result.planId);
    setManualPlanKey(result.planKey);
    setGeneratedPlan(result.plan);
    setGenerationStats(null);
    setStudyMode(nextStudyMode);
    setUserSelectedStudyMode(true);
    setInitialSemester(semester);
    setHasPlanLoaded(true);
  };

  const resolveSelectedPlanFromSavedList = async () => {
    try {
      const listRes = await apiFetch('/plan/list?currentOnly=true');
      if (!listRes.ok) {
        setSavedPlans([]);
        return null;
      }

      const planList = await listRes.json();
      const availablePlans = Array.isArray(planList) ? planList : [];
      setSavedPlans(availablePlans);
      if (availablePlans.length === 0) return null;

      const storedSemester = sessionStorage.getItem('planist:lastSemesterFilter');
      const storedMode = sessionStorage.getItem('planist:lastStudyModeLabel');
      const normalizedStoredSemester = storedSemester && storedSemester !== 'all' ? String(storedSemester).trim() : null;
      const normalizedStoredMode = storedMode && ['STAC', 'NSTAC'].includes(String(storedMode).trim()) ? String(storedMode).trim() : null;

      const matchedPlan = planList.find((entry) => {
        const planKey = entry?.planKey || '';
        const { semester: planSemester, studyMode: planMode } = parsePlanVariantKey(planKey);

        const matchesSemester = !normalizedStoredSemester || planSemester === normalizedStoredSemester.split('|')[0];
        const matchesMode = !normalizedStoredMode || planMode === normalizedStoredMode;
        const matchesSemesterVariant = !normalizedStoredSemester || planKey.startsWith(`${normalizedStoredSemester.split('|')[0]}|`);

        return matchesSemester && matchesMode && matchesSemesterVariant;
      }) || planList[0];

      if (!matchedPlan?.planId) return null;

      if (matchedPlan.manual) {
        await apiFetch(`/plan/${matchedPlan.planId}/manual/synchronize`, {
          method: 'POST',
          body: JSON.stringify({ planKey: matchedPlan.planKey }),
        });
      }
      const structuredRes = await apiFetch(
        `/plan/structured/${matchedPlan.planId}?planKey=${encodeURIComponent(matchedPlan.planKey)}`
      );
      if (!structuredRes.ok) return null;
      return {
        plan: await structuredRes.json(),
        planId: matchedPlan.planId,
        planKey: matchedPlan.planKey,
        manual: Boolean(matchedPlan.manual),
      };
    } catch (err) {
      console.error('Błąd rozstrzygania planu z listy zapisanych planów:', err);
      return null;
    }
  };

  const handlePlanSemesterChange = async (semester, preferredMode) => {
    const listResponse = await apiFetch('/plan/list?currentOnly=true');
    if (!listResponse.ok) {
      throw new Error('Nie udało się pobrać zapisanych planów.');
    }
    const planList = await listResponse.json();
    const availablePlans = Array.isArray(planList) ? planList : [];
    setSavedPlans(availablePlans);

    const candidates = availablePlans.filter((entry) => {
      const variant = parsePlanVariantKey(entry.planKey);
      return getPlannerSemesters(variant.semester).includes(String(semester));
    });
    if (candidates.length === 0) return false;

    const latestCandidates = [...candidates].sort((left, right) => (
      new Date(right.date || 0) - new Date(left.date || 0)
      || Number(right.planId) - Number(left.planId)
    ));
    const selectedPlan = latestCandidates.find((entry) => (
      parsePlanVariantKey(entry.planKey).studyMode === preferredMode
    )) || latestCandidates[0];
    if (!selectedPlan) return false;
    const selectedMode = parsePlanVariantKey(selectedPlan.planKey).studyMode || preferredMode || 'STAC';
    if (selectedPlan.manual) {
      await apiFetch(`/plan/${selectedPlan.planId}/manual/synchronize`, {
        method: 'POST',
        body: JSON.stringify({ planKey: selectedPlan.planKey }),
      });
    }
    const response = await apiFetch(`/plan/structured/${selectedPlan.planId}?planKey=${encodeURIComponent(selectedPlan.planKey)}`);
    if (!response.ok) {
      throw new Error('Nie udało się pobrać wybranego planu.');
    }

    setGeneratedPlan(await response.json());
    setGenerationStats(null);
    setManualPlanId(selectedPlan.manual ? selectedPlan.planId : null);
    setManualPlanKey(selectedPlan.manual ? selectedPlan.planKey : '');
    setStartManualEditing(false);
    setStudyMode(selectedMode);
    setUserSelectedStudyMode(true);
    setInitialSemester(String(semester));
    setHasPlanLoaded(true);
    return selectedMode;
  };

  const handleNavigateToPlan = async (selectedPlan) => {
    if (!selectedPlan?.planId || !selectedPlan?.planKey) {
      throw new Error('Nie można wskazać planu docelowego.');
    }
    if (selectedPlan.manual) {
      await apiFetch(`/plan/${selectedPlan.planId}/manual/synchronize`, {
        method: 'POST',
        body: JSON.stringify({ planKey: selectedPlan.planKey }),
      });
    }
    const plan = await apiFetch(
      `/plan/structured/${selectedPlan.planId}?planKey=${encodeURIComponent(selectedPlan.planKey)}`
    );
    const variant = parsePlanVariantKey(selectedPlan.planKey);
    const semester = getPlannerSemesters(variant.semester)[0] || String(variant.semester);
    const nextStudyMode = variant.studyMode || 'STAC';

    setGeneratedPlan(plan);
    setGenerationStats(null);
    setManualPlanId(selectedPlan.manual ? selectedPlan.planId : null);
    setManualPlanKey(selectedPlan.manual ? selectedPlan.planKey : '');
    setStartManualEditing(Boolean(selectedPlan.manual));
    setStudyMode(nextStudyMode);
    setUserSelectedStudyMode(true);
    setInitialSemester(semester);
    setHasPlanLoaded(true);
    setPlanViewKey((current) => current + 1);
    sessionStorage.setItem('planist:lastSemesterFilter', semester);
    sessionStorage.setItem('planist:lastStudyModeLabel', nextStudyMode);
  };

  const handleViewPlan = async () => {
    setStartManualEditing(false);
    try {
      const preferredPlan = await resolveSelectedPlanFromSavedList();
      if (preferredPlan) {
        setGeneratedPlan(preferredPlan.plan);
        setManualPlanId(preferredPlan.manual ? preferredPlan.planId : null);
        setManualPlanKey(preferredPlan.manual ? preferredPlan.planKey : '');
        setGenerationStats(null);
        if (!userSelectedStudyMode) {
          const planMode = resolvePlanStudyMode(preferredPlan.plan, preferredPlan.planKey);
          if (planMode === 'STAC' || planMode === 'NSTAC') {
            setStudyMode(planMode);
          }
        }
        const planSemester = resolvePlanSemester(preferredPlan.plan, preferredPlan.planKey);
        if (planSemester) {
          setInitialSemester(planSemester);
        }
        setHasPlanLoaded(true);
      } else {
        setManualPlanId(null);
        setManualPlanKey('');
        let data;
        try {
          data = await apiFetch('/plan/last');
        } catch (error) {
          if (error?.status === 404) {
            setGeneratedPlan({});
            setGenerationStats(null);
            setInitialSemester(null);
            setHasPlanLoaded(false);
            return;
          }
          throw error;
        }
        if (data?.empty || !data?.results || Object.keys(data.results).length === 0) {
          setGeneratedPlan({});
          setGenerationStats(null);
          setInitialSemester(null);
          setHasPlanLoaded(false);
          return;
        }
        setGeneratedPlan(data);
        setGenerationStats(null);
        if (!userSelectedStudyModeRef.current) {
          const planMode = resolvePlanStudyMode(data);
          if (planMode === 'STAC' || planMode === 'NSTAC') {
            setStudyMode(planMode);
          }
        }
        const planSemester = resolvePlanSemester(data);
        if (planSemester) {
          setInitialSemester(planSemester);
        }
        setHasPlanLoaded(true);
      }
    } catch (err) {
      console.error('Błąd pobierania planu:', err);
      setGeneratedPlan({});
      setGenerationStats(null);
      setInitialSemester(null);
      setHasPlanLoaded(false);
    } finally {
      setActiveView('viewPlan');
    }
  };

  const openGroupComposition = () => {
    setActiveView('groupComposition');
  };

  useEffect(() => {
    const loadSlots = async () => {
    try {
      const res = await apiFetch('/slots');
      if (!res.ok) throw new Error('Błąd pobierania slotów');
      const data = await res.json();
      setSlots(data);
    } catch (err) {
      console.error(err);
    }
    };
    loadSlots();
    }, []);

  useEffect(() => {
    if (activeView !== null) return undefined;

    let active = true;
    const loadAvailabilityProposals = async () => {
      try {
        const response = await apiFetch('/plan/availability/proposals');
        if (!response.ok) throw new Error('Nie udało się pobrać powiadomień o dostępności.');
        const data = await response.json();
        if (active) {
          setAvailabilityProposals(Array.isArray(data.proposals) ? data.proposals : []);
          setAvailabilityProposalError('');
        }
      } catch (error) {
        console.error('Błąd pobierania powiadomień o dostępności:', error);
        if (active) {
          setAvailabilityProposalError(error.message || 'Nie udało się pobrać powiadomień o dostępności.');
        }
      }
    };

    const initialLoadId = window.setTimeout(() => {
      void loadAvailabilityProposals();
    }, 0);
    const intervalId = window.setInterval(() => {
      void loadAvailabilityProposals();
    }, 60000);

    return () => {
      active = false;
      window.clearTimeout(initialLoadId);
      window.clearInterval(intervalId);
    };
  }, [activeView]);

  useEffect(() => {
    if (activeView !== null) return undefined;

    let active = true;
    const loadScheduleReviews = async () => {
      try {
        const reviews = await apiFetch('/auth/plan-reviews');
        if (active) {
          setScheduleReviewRequests(
            reviews.filter((review) => review.status === 'revision_requested')
          );
          setScheduleReviewError('');
        }
      } catch (error) {
        console.error('Nie udało się pobrać decyzji dotyczących harmonogramów:', error);
        if (active) {
          setScheduleReviewError(error.message || 'Nie udało się pobrać decyzji dotyczących harmonogramów.');
        }
      }
    };

    const initialLoadId = window.setTimeout(() => {
      void loadScheduleReviews();
    }, 0);
    const intervalId = window.setInterval(() => {
      void loadScheduleReviews();
    }, 60000);

    return () => {
      active = false;
      window.clearTimeout(initialLoadId);
      window.clearInterval(intervalId);
    };
  }, [activeView]);

  useEffect(() => {
    userSelectedStudyModeRef.current = userSelectedStudyMode;
  }, [userSelectedStudyMode]);

  useEffect(() => {
    let cancelled = false;

    const preloadPlan = async () => {
      try {
        const preferredPlan = await resolveSelectedPlanFromSavedList();
        if (preferredPlan && !cancelled) {
          setGeneratedPlan(preferredPlan.plan);
          setManualPlanId(preferredPlan.manual ? preferredPlan.planId : null);
          setManualPlanKey(preferredPlan.manual ? preferredPlan.planKey : '');
          setGenerationStats(null);
          if (!userSelectedStudyModeRef.current) {
            const planMode = resolvePlanStudyMode(preferredPlan.plan, preferredPlan.planKey);
            if (planMode === 'STAC' || planMode === 'NSTAC') {
              setStudyMode(planMode);
            }
          }
          const planSemester = resolvePlanSemester(preferredPlan.plan, preferredPlan.planKey);
          if (planSemester) {
            setInitialSemester(planSemester);
          }
          setHasPlanLoaded(true);
          return;
        }

        let data;
        try {
          data = await apiFetch('/plan/last');
        } catch (error) {
          if (error?.status === 404) return;
          throw error;
        }
        if (!cancelled) {
          setManualPlanId(null);
          setManualPlanKey('');
          setGeneratedPlan(data);
          setGenerationStats(null);
          if (!userSelectedStudyModeRef.current) {
            const planMode = resolvePlanStudyMode(data);
            if (planMode === 'STAC' || planMode === 'NSTAC') {
              setStudyMode(planMode);
            }
          }
          const planSemester = resolvePlanSemester(data);
          if (planSemester) {
            setInitialSemester(planSemester);
          }
          setHasPlanLoaded(true);
        }
      } catch (err) {
        if (!cancelled) {
          console.error('Błąd wstępnego pobierania planu:', err);
        }
      }
    };

    if (user) {
      preloadPlan();
    }

    return () => {
      cancelled = true;
    };
  }, [user]);

    if (activeView === 'scenarios') {
        return <ScenarioCompare onBack={() => setActiveView(null)} />;
    }

    if (activeView === 'generator') {
        return <Generator user={user} onGenerate={handlePlanGenerated} slots={slots} />;
    }

  if (activeView === 'lecturerAvailability') {
    return <LecturerAvailability onOpenView={setActiveView} />;
  }

  if (activeView === 'browsePlans') {
    return <BrowsePlans onBack={() => setActiveView(null)} />;
  }

  if (activeView === 'viewLastPlan') {
    return <ViewLastPlan onBack={() => setActiveView(null)} />;
  }

  if (activeView === 'planGeneration') {
    return <PlanGeneration onBack={() => setActiveView(null)} onOpenView={setActiveView} />;
  }


  const pageStyle = {
    fontSize: `${fontScale}%`,
    filter: `contrast(${contrast}%)`,
  }

  if (activeView === 'viewPlan') {
    return <ViewPlan
      key={`${manualPlanId || generatedPlan?.metadata?.id_plan || 'viewPlan'}|${manualPlanKey || initialSemester || ''}|${planViewKey}`}
      user={user}
      plan={generatedPlan}
      hasPlanLoaded={hasPlanLoaded}
      stats={generationStats}
      onClear={() => {
        setGeneratedPlan({});
        setGenerationStats(null);
        setManualPlanId(null);
        setManualPlanKey('');
      }}
      studyMode={studyMode}
      initialSemester={initialSemester}
      manualPlanId={manualPlanId}
      manualPlanKey={manualPlanKey}
      startManualEditing={startManualEditing}
      onManualPlanChange={handleManualPlanChange}
      onPlanSemesterChange={handlePlanSemesterChange}
      onNavigateToPlan={handleNavigateToPlan}
      savedPlans={savedPlans}
    />;
  }

  if (activeView === 'weekendSessions') {
    return <WeekendSessions />;
  }

  if (activeView === 'groupComposition') {
    return (
      <div className="student-menu-page plan-viewer-page">
        <div className="student-plan-card">
          <div className="plan-header">
            <h2>Składy grup</h2>
          </div>

          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem', borderBottom: '1px solid #eee', paddingBottom: '1rem' }}>
            <button
              type="button"
              className="card-back-button"
              onClick={() => {
                setStudyMode('STAC');
                setUserSelectedStudyMode(true);
              }}
              style={{
                width: 'auto',
                ...(studyMode !== 'STAC' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' })
              }}
            >
              Stacjonarne (STAC)
            </button>
            <button
              type="button"
              className="card-back-button"
              onClick={() => {
                setStudyMode('NSTAC');
                setUserSelectedStudyMode(true);
              }}
              style={{
                width: 'auto',
                ...(studyMode !== 'NSTAC' && { background: '#f0f0f0', color: '#333', boxShadow: 'none' })
              }}
            >
              Niestacjonarne (NSTAC)
            </button>
          </div>

          <GroupCompositionViewer studyMode={studyMode} initialSemester={initialSemester} />
        </div>
      </div>
    );
  }

  // jeśli planista nie jest zalogowany, pokazujemy podgląd tylko z wygenerowanego planu
  if (!user && activeView === 'generator') {
    return <Generator user={user} onGenerate={handlePlanGenerated} slots={slots} />
  }

  return (
    <div className="student-menu-page" style={pageStyle}>
      <div className="student-menu-header">
        <div className="student-menu-user">
          <div>
            <strong>Menu planisty</strong>
            <div className="student-menu-user-info">Jesteś zalogowany jako {user?.login || 'planista'}</div>
          </div>
        </div>

        <div className="student-menu-accessibility">
          <button type="button" onClick={() => setFontScale((value) => Math.min(value + 10, 160))}>A+</button>
          <button type="button" onClick={() => setFontScale((value) => Math.max(value - 10, 80))}>A-</button>
          <button type="button" onClick={() => setContrast((value) => Math.min(value + 15, 200))}>K+</button>
          <button type="button" onClick={() => setContrast((value) => Math.max(value - 15, 80))}>K-</button>
        </div>
      </div>

      {availabilityProposalError && (
        <p className="planner-availability-notification-error" role="alert">
          {availabilityProposalError}
        </p>
      )}
      {availabilityProposals.length > 0 && (
        <section className="planner-availability-notification" aria-labelledby="planner-availability-notification-title">
          <div className="planner-availability-notification__header">
            <h2 id="planner-availability-notification-title">Oczekujące zgłoszenia dostępności</h2>
            <span className="planner-availability-notification__count">{availabilityProposals.length}</span>
          </div>
          <ul>
            {availabilityProposals.slice(0, 3).map((proposal) => (
              <li key={`${proposal.wykladowca_id}-${proposal.rok_akademicki}-${proposal.semestr_numer}-${proposal.tryb_studiow}-${proposal.specjalnosc || ''}`}>
                <div>
                  <strong>{getAvailabilityProposalLecturerName(proposal)}</strong>
                  <span>{getAvailabilityProposalScope(proposal)}</span>
                </div>
                <p>{summarizeAvailabilityProposal(proposal.availability)}</p>
                <time dateTime={proposal.submitted_at || undefined}>
                  {formatAvailabilityProposalDate(proposal.submitted_at)}
                </time>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => setActiveView('lecturerAvailability')}>
            Zobacz zgłoszenia
          </button>
        </section>
      )}

      {scheduleReviewError && (
        <p className="planner-availability-notification-error" role="alert">
          {scheduleReviewError}
        </p>
      )}
      {scheduleReviewRequests.length > 0 && (
        <section className="planner-availability-notification" aria-labelledby="planner-schedule-review-title">
          <div className="planner-availability-notification__header">
            <h2 id="planner-schedule-review-title">Harmonogramy cofnięte do poprawy</h2>
            <span className="planner-availability-notification__count">{scheduleReviewRequests.length}</span>
          </div>
          <ul>
            {scheduleReviewRequests.map((review) => {
              const [semester, specialization, studyMode] = review.planKey.split('|');
              const scope = `Semestr ${semester}${specialization && specialization !== 'Ogólne' ? ` / ${specialization}` : ''}${studyMode ? ` (${studyMode})` : ''}`;
              return (
                <li key={`${review.planId}|${review.planKey}`}>
                  <div>
                    <strong>{scope}</strong>
                    <span>Planista: uwagi dyrektora</span>
                  </div>
                  <p>{review.comment}</p>
                  {review.reviewedAt && (
                    <time dateTime={review.reviewedAt}>
                      {new Date(review.reviewedAt).toLocaleString('pl-PL')}
                    </time>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await handleNavigateToPlan({
                          planId: review.planId,
                          planKey: review.planKey,
                          manual: review.manual,
                        });
                        setActiveView('viewPlan');
                      } catch (error) {
                        setScheduleReviewError(error.message || 'Nie udało się otworzyć harmonogramu.');
                      }
                    }}
                  >
                    Otwórz harmonogram do poprawy
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <div className="student-menu-panel">
        <button type="button" onClick={handleViewPlan} title="Wyświetl plan zajęć">
          Wyświetl plan zajęć
        </button>
        <button type="button" onClick={() => setActiveView('generator')} title="Przejdź do menu generatora">
          Wygeneruj plan zajęć
        </button>
        <button type="button" onClick={() => setActiveView('viewLastPlan')} title="Podgląd ostatnio opublikowanego planu">
          Ostatnio opublikowany plan
        </button>
        <button type="button" onClick={() => setActiveView('browsePlans')} title="Przeglądaj i edytuj zapisane plany">
          Przeglądaj zapisane plany
        </button>
        <button type="button" onClick={() => setActiveView('planGeneration')} title="Klasyczny generator planu">
          Generator planu (widok klasyczny)
        </button>
        <button type="button" onClick={() => setActiveView('weekendSessions')} title="Organizuj terminy zjazdów dla studiów niestacjonarnych">
          Organizuj zjazdy niestacjonarne
        </button>
        <button type="button" onClick={() => setActiveView('lecturerAvailability')} title="Zarządzaj dostępnością prowadzących">
          Dostępność prowadzących
          {availabilityProposals.length > 0 && (
            <span className="planner-availability-menu-badge">{availabilityProposals.length}</span>
          )}
        </button>
        <button type="button" onClick={() => {
          setFormStatus({ type: '', message: '' });
          setShowManualSetup((value) => !value);
        }} title="Utwórz pusty plan i rozmieść zajęcia samodzielnie">
          Ułóż plan ręcznie
        </button>
        {showManualSetup && (
          <div className="manual-plan-dialog-backdrop" onClick={() => setShowManualSetup(false)}>
            <div
              className="manual-plan-dialog"
              role="dialog"
              aria-modal="true"
              aria-labelledby="manual-plan-dialog-title"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="manual-plan-dialog-header">
                <div>
                  <p className="manual-plan-dialog-kicker">Nowy plan</p>
                  <h3 id="manual-plan-dialog-title">Ułóż plan ręcznie</h3>
                </div>
                <button
                  type="button"
                  className="manual-plan-dialog-close"
                  aria-label="Zamknij okno konfiguracji ręcznego układania planu"
                  onClick={() => setShowManualSetup(false)}
                >
                  ×
                </button>
              </div>

              <div className="manual-plan-setup">
                <label>
                  Semestr
                  <select value={manualSemester} onChange={(event) => {
                    setManualSemester(event.target.value);
                    setManualSpecialization(event.target.value === '1' ? 'INF' : 'Ogólne');
                  }}>
                    {Array.from({ length: 8 }, (_, index) => String(index + 1)).map((semester) => (
                      <option key={semester} value={semester}>Semestr {semester}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Tryb studiów
                  <select value={manualMode} onChange={(event) => setManualMode(event.target.value)}>
                    <option value="STAC">Stacjonarne</option>
                    <option value="NSTAC">Niestacjonarne</option>
                  </select>
                </label>
                {manualSemester === '1' && (
                  <label>
                    Kierunek
                    <select value={manualSpecialization} onChange={(event) => setManualSpecialization(event.target.value)}>
                      <option value="INF">INF (Informatyka)</option>
                      <option value="IDSI">IDSI</option>
                    </select>
                  </label>
                )}
                {['5', '6', '8'].includes(manualSemester) && (
                  <label>
                    Specjalność
                    <select value={manualSpecialization} onChange={(event) => setManualSpecialization(event.target.value)}>
                      {['Ogólne', 'CTS', 'IOSI', 'ISP', 'CTS+ISP', 'CTS+IOSI', 'CTS+IOSI+ISP'].map((specialization) => (
                        <option key={specialization} value={specialization}>{specialization}</option>
                      ))}
                    </select>
                  </label>
                )}
                <button type="button" onClick={handleStartManualPlan} disabled={manualPlanLoading}>
                  {manualPlanLoading ? 'Tworzenie planu...' : 'Rozpocznij układanie'}
                </button>
                {formStatus.message && (
                  <p
                    className={`form-notice ${formStatus.type === 'error' ? 'form-error' : 'form-success'}`}
                    role="alert"
                  >
                    {formStatus.message}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
        <button type="button" onClick={() => openGroupComposition()} title="Wyświetl składy grup dla semestru">
          Składy grup
        </button>
        <button type="button" onClick={() => setActiveView('scenarios')} title="Porównuj scenariusze i eksportuj plany">
          Scenariusze planów
        </button>
        <button type="button" onClick={handleLogout}>
          Wyloguj się
        </button>
      </div>
    </div>
  )
}

export default Menu
