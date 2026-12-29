import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n.ts';
import './styles.css';
import { App } from './App.tsx';
import { AppOnly } from './components/AppOnly.tsx';
import { installShortcutGuard } from './recorder.ts';
import { isTauri } from './bridge.ts';

installShortcutGuard();

// The student screens exist only inside the installed app (the server refuses anything else).
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isTauri ? <App /> : <AppOnly />}
  </StrictMode>,
);
