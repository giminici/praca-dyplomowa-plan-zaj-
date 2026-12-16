import { useCallback, useEffect, useRef, useState } from 'react';

export const getAppRoute = () => {
  const hash = window.location.hash;
  if (!hash.startsWith('#/')) return '/';
  return hash.slice(1);
};

export const navigateToAppRoute = (route, { replace = false } = {}) => {
  const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
  const method = replace ? 'replaceState' : 'pushState';
  window.history[method](
    { ...window.history.state, appRoute: normalizedRoute },
    '',
    `#${normalizedRoute}`,
  );
};

const getViewForNamespace = (namespace) => {
  const route = getAppRoute();
  const baseRoute = `/${namespace}`;
  if (route === baseRoute) return null;
  if (!route.startsWith(`${baseRoute}/`)) return null;

  const encodedView = route.slice(baseRoute.length + 1);
  try {
    return decodeURIComponent(encodedView) || null;
  } catch {
    return null;
  }
};

export const useBrowserHistoryView = (namespace) => {
  const [activeView, setActiveViewState] = useState(() => getViewForNamespace(namespace));
  const activeViewRef = useRef(activeView);

  useEffect(() => {
    const syncWithBrowserHistory = () => {
      const nextView = getViewForNamespace(namespace);
      activeViewRef.current = nextView;
      setActiveViewState(nextView);
    };

    window.addEventListener('popstate', syncWithBrowserHistory);
    const route = getAppRoute();
    if (route !== `/${namespace}` && !route.startsWith(`/${namespace}/`)) {
      navigateToAppRoute(`/${namespace}`, { replace: true });
    }

    return () => window.removeEventListener('popstate', syncWithBrowserHistory);
  }, [namespace]);

  const setActiveView = useCallback((nextValue) => {
    const nextView = typeof nextValue === 'function'
      ? nextValue(activeViewRef.current)
      : nextValue;
    if (nextView === activeViewRef.current) return;

    activeViewRef.current = nextView;
    const route = nextView == null
      ? `/${namespace}`
      : `/${namespace}/${encodeURIComponent(nextView)}`;
    navigateToAppRoute(route);
    setActiveViewState(nextView);
  }, [namespace]);

  return [activeView, setActiveView];
};
