import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { StoreProvider, workoutRunning } from './lib/store';
import './styles.css';

// Offline support: caches the app, photos and fonts; updates itself quietly.
// Android keeps an installed app alive in the background, so it rarely restarts on its own and
// would keep running an old version. Look for a new one whenever the app comes back on screen
// (and every half hour while it's open), but never during a workout, since an update reloads the page.
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => {
      if (document.visibilityState === 'visible' && !workoutRunning && navigator.onLine) void reg.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    window.setInterval(check, 30 * 60_000);
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>
);
