const weekdays = [
  { value: 'Poniedzialek', label: 'Poniedziałek' },
  { value: 'Wtorek', label: 'Wtorek' },
  { value: 'Sroda', label: 'Środa' },
  { value: 'Czwartek', label: 'Czwartek' },
  { value: 'Piatek', label: 'Piątek' },
  { value: 'Sobota', label: 'Sobota' },
  { value: 'Niedziela', label: 'Niedziela' },
];

export const getAvailabilityProposalLecturerName = (proposal) => (
  [proposal.tytul_naukowy, proposal.imie, proposal.nazwisko]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part) => part.trim())
    .join(' ')
  || `Prowadzący ${proposal.wykladowca_id}`
);

export const getAvailabilityProposalScope = (proposal) => {
  const semester = String(proposal.semestr_numer).toUpperCase() === 'ALL'
    ? 'Cały rok'
    : `Semestr ${proposal.semestr_numer}`;
  const studyMode = ['NST', 'NSTAC'].includes(String(proposal.tryb_studiow).toUpperCase())
    ? 'Niestacjonarne'
    : 'Stacjonarne';
  return `${proposal.rok_akademicki} · ${semester} · ${studyMode}${proposal.specjalnosc ? ` · ${proposal.specjalnosc}` : ''}`;
};

export const summarizeAvailabilityProposal = (availability) => {
  const intervals = weekdays.flatMap(({ value, label }) => {
    const config = availability?.[value];
    if (!config?.enabled || !Array.isArray(config.segments)) return [];
    return config.segments
      .filter((segment) => typeof segment?.start === 'string' && typeof segment?.end === 'string')
      .map((segment) => `${label} ${segment.start}–${segment.end}`);
  });
  return intervals.length ? intervals.join(' · ') : 'Nie wskazano dostępnych przedziałów';
};

export const formatAvailabilityProposalDate = (value) => {
  if (!value) return 'Data zgłoszenia niedostępna';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Data zgłoszenia niedostępna'
    : date.toLocaleString('pl-PL');
};
