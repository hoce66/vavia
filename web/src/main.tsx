import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { StoreProvider } from './lib/state';
import '@fontsource-variable/sora';
import '@fontsource-variable/manrope';
import './styles.css';
import './dashboard.css';
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><StoreProvider><App /></StoreProvider></React.StrictMode>,
);
