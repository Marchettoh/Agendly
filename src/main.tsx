import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import '@fontsource-variable/inter';
import './index.css';
import App from './App';
import { installErrorMonitoring } from './lib/monitoring';

registerSW({ immediate: true });

// Chiede al browser di non cancellare sessione e dati offline quando lo spazio scarseggia.
navigator.storage?.persist?.().catch(() => undefined);

installErrorMonitoring();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
