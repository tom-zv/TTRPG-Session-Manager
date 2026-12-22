// First: it fixes the cascade layer order for every stylesheet imported after it.
import '../styles/layers.css';
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
import '../styles/base.css';
import '../styles/common.css';
import '../styles/interactive.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
