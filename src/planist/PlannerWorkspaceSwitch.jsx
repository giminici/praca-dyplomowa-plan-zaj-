const workspaceViews = [
  { id: 'planGeneration', label: 'Generowanie planu' },
  { id: 'lecturerAvailability', label: 'Dostępność prowadzących' },
];

function PlannerWorkspaceSwitch({ activeView, onOpenView }) {
  if (typeof onOpenView !== 'function') return null;

  return (
    <nav
      className="planner-workspace-switch"
      aria-label="Przełączanie między generowaniem planu i dostępnością prowadzących"
    >
      {workspaceViews.map((view) => {
        const isActive = activeView === view.id;
        return (
          <button
            key={view.id}
            type="button"
            className={isActive ? 'is-active' : undefined}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => {
              if (!isActive) onOpenView(view.id);
            }}
          >
            {view.label}
          </button>
        );
      })}
    </nav>
  );
}

export default PlannerWorkspaceSwitch;
