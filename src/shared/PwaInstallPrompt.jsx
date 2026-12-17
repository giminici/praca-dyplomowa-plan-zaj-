import { useEffect, useState } from 'react';

function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const handleBeforeInstallPrompt = (event) => {
      event.preventDefault();
      setDeferredPrompt(event);
    };
    const handleInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
    };
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleInstalled);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleInstalled);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try {
      await deferredPrompt.userChoice;
    } catch {
      // ignorujemy anulowanie instalacji
    }
    setDeferredPrompt(null);
  };

  if (isOnline && (!deferredPrompt || installed)) return null;

  return (
    <div
      role="status"
      style={{
        position: 'fixed',
        left: '50%',
        bottom: '16px',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        padding: '10px 14px',
        borderRadius: '10px',
        background: isOnline ? '#4c1d95' : '#7f1d1d',
        color: '#fff',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        fontSize: '0.9rem',
      }}
    >
      {isOnline ? (
        <>
          <span>Zainstaluj aplikację Planer zajęć na urządzeniu.</span>
          <button type="button" onClick={handleInstall}>Zainstaluj</button>
        </>
      ) : (
        <span>Brak połączenia z internetem — część funkcji może być niedostępna.</span>
      )}
    </div>
  );
}

export default PwaInstallPrompt;
