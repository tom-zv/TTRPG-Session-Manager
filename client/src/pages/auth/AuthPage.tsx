import React, { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { GiDiceTwentyFacesTwenty } from 'react-icons/gi';
import LoginForm from './components/LoginForm.js';
import RegisterForm from './components/RegisterForm.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import { Button } from 'src/components/Button/Button.js';
import { forgetInvitation, invitationIn, storedInvitation, storeInvitation } from 'src/services/invitationLink.js';
import styles from './components/Auth.module.css';

/**
 * The invitation of the link this page was opened with. The code is taken out of the address at once
 * and kept for this tab until it is used or refused, or somebody is signed in.
 */
function useInvitation(isAuthenticated: boolean) {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [stored, setStored] = useState(storedInvitation);
  const opened = invitationIn(hash);

  useEffect(() => {
    if (isAuthenticated) {
      forgetInvitation();
    } else if (opened) {
      storeInvitation(opened);
      setStored(opened);
      // The router's own history.replaceState: it must forget the code as the address does.
      void navigate({ hash: '' }, { replace: true });
    }
  }, [isAuthenticated, opened, navigate]);

  return {
    invitation: opened ?? stored,
    forget: () => { forgetInvitation(); setStored(null); },
  };
}

const AuthPage: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();
  const { invitation, forget } = useInvitation(isAuthenticated);
  const [hasAccount, setHasAccount] = useState(false);
  const [registered, setRegistered] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  // Another link opened in this tab starts at its form again.
  const [shownFor, setShownFor] = useState(invitation);
  if (invitation !== null && invitation !== shownFor) {
    setShownFor(invitation);
    setHasAccount(false);
    setRegistered(false);
    setRefusal(null);
  }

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

        {invitation !== null && !hasAccount ? (
          <section aria-label="Register">
            <p className={styles.intro}>Your GM invited you. Make your account to join the campaign.</p>
            <RegisterForm
              invitation={invitation}
              onRefused={message => { forget(); setRefusal(message); }}
              onNotSignedIn={() => { forget(); setRegistered(true); }}
            />
          </section>
        ) : (
          <section aria-label="Log in">
            {registered && <p className={styles.notice} role="status">Account created. Log in to continue.</p>}
            {refusal && <p className={styles.error} role="alert">{refusal} If you already made your account with it, log in.</p>}
            <LoginForm />
          </section>
        )}

        {invitation !== null ? (
          <Button variant="ghost" size="lg" onClick={() => setHasAccount(!hasAccount)}>
            {hasAccount ? 'Register with my invitation' : 'I already have an account'}
          </Button>
        ) : !registered && !refusal && (
          <p className={styles.intro}>No account yet? Ask your GM for an invitation.</p>
        )}
      </div>
    </main>
  );
};

export default AuthPage;
