import React, { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { GiDiceTwentyFacesTwenty } from 'react-icons/gi';
import LoginForm from './components/LoginForm.js';
import RegisterForm from './components/RegisterForm.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import styles from './components/Auth.module.css';

type AuthMode = 'login' | 'register';

const MODES: { mode: AuthMode; label: string }[] = [
  { mode: 'login', label: 'Log in' },
  { mode: 'register', label: 'Register' },
];

const AuthPage: React.FC = () => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [registered, setRegistered] = useState(false);
  const { isAuthenticated, isLoading } = useAuth();

  // If user is already authenticated, redirect to home
  if (isAuthenticated && !isLoading) {
    return <Navigate to="/" replace />;
  }

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <header className={styles.brand}>
          <GiDiceTwentyFacesTwenty className={styles.brandMark} aria-hidden="true" />
          <h1 className={styles.title}>TTRPG Session Manager</h1>
          <p className={styles.tagline}>Music, encounters and rules for your table.</p>
        </header>

        <div className={styles.modeSwitch} role="tablist" aria-label="Account">
          {MODES.map(({ mode: option, label }) => (
            <button
              key={option}
              type="button"
              role="tab"
              id={`auth-tab-${option}`}
              aria-selected={mode === option}
              aria-controls="auth-panel"
              className={styles.modeTab}
              onClick={() => { setMode(option); setRegistered(false); }}
            >
              {label}
            </button>
          ))}
        </div>

        <div id="auth-panel" role="tabpanel" aria-labelledby={`auth-tab-${mode}`}>
          {mode === 'login' ? (
            <>
              {registered && <p className={styles.notice} role="status">Account created. Log in to continue.</p>}
              <LoginForm />
            </>
          ) : (
            <RegisterForm onNotSignedIn={() => { setMode('login'); setRegistered(true); }} />
          )}
        </div>
      </div>
    </main>
  );
};

export default AuthPage;
