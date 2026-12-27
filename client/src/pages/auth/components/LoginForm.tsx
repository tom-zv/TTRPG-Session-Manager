import React, { useState } from 'react';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import { Button } from 'src/components/Button/Button.js';
import styles from './Auth.module.css';

const LoginForm: React.FC = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { login, isLoading, storageError, sessionUnverified, checkSession } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!username || !password) {
      setError('Please enter both username and password');
      return;
    }

    try {
      await login({ username, password });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    }
  };

  return (
    <div>
      {(error || storageError) && <p className={styles.error} role="alert">{error ?? storageError}</p>}
      {sessionUnverified && !isLoading && !storageError && (
        <div className={styles.notice}>
          Couldn’t check your saved login.
          <Button variant="ghost" onClick={() => void checkSession()}>Check again</Button>
        </div>
      )}
      <form onSubmit={handleSubmit} className={styles.form} noValidate>
        <div className={styles.field}>
          <label htmlFor="username">Username</label>
          <input
            id="username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={isLoading}
            aria-invalid={error !== null && !username ? true : undefined}
            required
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={isLoading}
            aria-invalid={error !== null && !password ? true : undefined}
            required
          />
        </div>
        <Button type="submit" variant="primary" size="lg" className={styles.submit} loading={isLoading}>
          Log in
        </Button>
      </form>
    </div>
  );
};

export default LoginForm;
