import { createRoot } from 'react-dom/client';
import '../../../src/ui/lib/theme.css';
import './tokens.css';
import './styles.css';
import { App } from './App';
import { runWindowSettingsMigrations } from './settings-migrate';

// This build's settings ledger first, so nothing reads a key before it is where this build looks (docs/settings.md)
void runWindowSettingsMigrations().finally(() => createRoot(document.getElementById('root')!).render(<App />));
