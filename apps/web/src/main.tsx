import React from 'react';
import ReactDOM from 'react-dom/client';

import './i18n';
import './styles/index.css';
import { App } from './App';
import { applyThemeToDom, loadInitialTheme } from './store/useStudioStore';

// Sync persisted skin synchronously before first paint to prevent dark-flash on light reload.
applyThemeToDom(loadInitialTheme());

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
