import React, { useEffect } from 'react';
import { CompanionOverlay } from './components/CompanionOverlay';
import { useCompanionStore } from './stores/companionStore';
import { useDesktopStore } from './stores/desktopStore';

export const App: React.FC = () => {
  const { isChatOpen, setIsChatOpen, isDashboardOpen, setIsDashboardOpen, hydrateDesktopPersistence } = useCompanionStore();
  const hydrateDesktopSettings = useDesktopStore((s) => s.hydrateDesktopSettings);

  useEffect(() => {
    void hydrateDesktopPersistence();
    void hydrateDesktopSettings();
  }, [hydrateDesktopPersistence, hydrateDesktopSettings]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          document.fullscreenElement ||
          document.querySelector('[data-vcamp-game-fullscreen="true"]')
        ) {
          return;
        }
        if (isDashboardOpen) {
          setIsDashboardOpen(false);
        } else if (isChatOpen) {
          setIsChatOpen(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isChatOpen, isDashboardOpen, setIsChatOpen, setIsDashboardOpen]);

  return (
    <div className="w-full h-full bg-transparent overflow-hidden">
      <CompanionOverlay />
    </div>
  );
};

export default App;
