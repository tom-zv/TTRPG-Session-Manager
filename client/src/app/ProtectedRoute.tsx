import React, { useEffect } from 'react';
import { Link, Navigate, Outlet } from 'react-router-dom';
import { EmptyState } from 'src/components/EmptyState/EmptyState.js';
import { useAuth } from './contexts/AuthContext.js';

interface ProtectedRouteProps {
  children?: React.ReactNode;
}

const SESSION_RETRY_MS = 3000;

/** Retries only while it is on screen and drops a retry under way when it leaves, so nothing signs the old account back in behind the login form. */
const SessionUnverified: React.FC = () => {
  const { checkSession, cancelCheck } = useAuth();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let shown = true;
    const wait = () => {
      timer = setTimeout(() => void checkSession().then(() => { if (shown) wait(); }), SESSION_RETRY_MS);
    };
    wait();
    return () => { shown = false; clearTimeout(timer); cancelCheck(); };
  }, [checkSession, cancelCheck]);

  return (
    <div role="status">
      <EmptyState title="Can’t reach the server" action={<Link className="btn btn-secondary" to="/login">Log in again</Link>}>
        Trying again every few seconds. Your login is kept.
      </EmptyState>
    </div>
  );
};

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const { isAuthenticated, isLoading, sessionUnverified } = useAuth();

  if (isLoading) {
    return <div>Loading...</div>;
  }

  if (!isAuthenticated && sessionUnverified) {
    return <SessionUnverified />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return children ? <>{children}</> : <Outlet />;
};

export default ProtectedRoute;