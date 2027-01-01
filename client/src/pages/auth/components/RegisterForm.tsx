import React, { useState } from 'react';
import { ACCOUNT_LIMITS, NEW_ACCOUNT_PASSWORD_MIN, PASSWORD_TOO_SHORT } from 'shared/DTO/users/types.js';
import { InvitationRefusedError, registerUser } from 'src/api/authApi.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import { Button } from 'src/components/Button/Button.js';
import styles from './Auth.module.css';

interface RegisterFormProps {
  /** The code of the GM's invitation. */
  invitation: string;
  /** The invitation cannot be used any more; the server's message. */
  onRefused: (message: string) => void;
  /** The invitation is spent, even if signing in or checking the session fails. */
  onRegistered: () => void;
}

const RegisterForm: React.FC<RegisterFormProps> = ({ invitation, onRefused, onRegistered }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const { login } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const form = e.currentTarget;
    setError(null);

    // Validation
    if (!username || !password || !email) {
      setError('Please fill in all required fields');
      return;
    }

    // The server counts it without the spaces around it.
    if (password.trim().length < NEW_ACCOUNT_PASSWORD_MIN) {
      setError(PASSWORD_TOO_SHORT);
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setIsLoading(true);
    try {
      await registerUser({ invitation, username, password, email });
    } catch (err) {
      if (err instanceof InvitationRefusedError) {
        onRefused(err.message);
        return;
      }
      setError(err instanceof Error ? err.message : 'Registration failed');
      setIsLoading(false);
      return;
    }
    // Another tab may already have opened its account while registration was pending.
    const stillHere = form.isConnected;
    onRegistered();
    if (!stillHere) return;
    try {
      await login({ username, password });
    } catch {
      // The login form now explains how to continue.
    }
  };

  return (
    <div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <form onSubmit={handleSubmit} className={styles.form}>
        <div className={styles.field}>
          <label htmlFor="username">Username</label>
          <input
            id="username"
            type="text"
            autoComplete="username"
            maxLength={ACCOUNT_LIMITS.username}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            disabled={isLoading}
            required
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            maxLength={ACCOUNT_LIMITS.email}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={isLoading}
            required
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            autoComplete="new-password"
            aria-describedby="passwordHint"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={isLoading}
            required
          />
          <p id="passwordHint" className={styles.hint}>At least {NEW_ACCOUNT_PASSWORD_MIN} characters.</p>
        </div>
        <div className={styles.field}>
          <label htmlFor="confirmPassword">Confirm Password</label>
          <input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            disabled={isLoading}
            required
          />
        </div>
        <Button type="submit" variant="primary" size="lg" className={styles.submit} loading={isLoading}>
          Register
        </Button>
      </form>
    </div>
  );
};

export default RegisterForm;
