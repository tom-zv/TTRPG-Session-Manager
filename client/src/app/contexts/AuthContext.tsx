import React, { createContext, useCallback, useState, useEffect, useContext, useRef } from 'react';
import { getCurrentUser, login, logout } from 'src/api/authApi.js'
import { storedSessionToken } from 'src/api/requestHeaders.js';
import { LoginDTO } from 'shared/DTO/auth/types.js';
import { onSessionRefused } from 'src/api/sessionRefused.js';
import { User, UserSession } from 'src/api/types.js';
import { disconnectSocket } from 'src/services/SocketService/socket.js';

interface AuthContextType {
  currentUser: User | null;
  sessionToken: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** The stored session could not be checked (server unreachable or failing); it is kept. */
  sessionUnverified: boolean;
  storageError: string | null;
  /** Checks the stored session again. */
  checkSession: () => Promise<void>;
  /** Drops the answer of a check still under way. The stored session stays. */
  cancelCheck: () => void;
  login: (credentials: LoginDTO) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const storageMessage = 'Your browser couldn’t save or read your login. Allow site storage or free up space, then log in again.';

// The browser must ignore the logout response's cookie clears, even if a new account
// signs in while this request is in flight. Only the explicitly named session ends.
function discardLogin(token: string) {
  void logout(token, 'omit').catch(() => console.warn('Could not end the unsaved login on the server.'));
}

function removeSessionToken() {
  try { localStorage.removeItem('sessionToken'); } catch { /* The server rejects the expired token. */ }
}

// A check or normal logout can already have sent Set-Cookie before this tab hears
// about the account switch. Refresh the winner's media cookies without changing React state.
function restoreMediaCookies(previous: string) {
  const stored = storedSessionToken();
  if (stored && stored !== previous) {
    void getCurrentUser(stored).catch(() => console.warn('Could not refresh media access.'));
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [token, setSessionToken] = useState(storedSessionToken);
  const sessionToken = token ?? null;
  const [storageError, setStorageError] = useState(token === undefined ? storageMessage : null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionUnverified, setSessionUnverified] = useState(false);

  // Each check, login and logout takes a number. An answer to an older one changes nothing.
  const attempt = useRef(0);
  const nextAttempt = useCallback(() => ++attempt.current, []);
  const cancelCheck = useCallback(() => { nextAttempt(); }, [nextAttempt]);

  /** Another tab signed in or out: leave this account at once, then check what is stored now. */
  const followStorage = useCallback((stored: string | null | undefined) => {
    nextAttempt();
    setCurrentUser(null);
    setSessionUnverified(false);
    setStorageError(stored === undefined ? storageMessage : null);
    setIsLoading(!!stored);
    setSessionToken(stored);
    disconnectSocket('/encounter');
  }, [nextAttempt]);

  const checkSession = useCallback(async () => {
    const id = nextAttempt();
    if (!sessionToken) {
      setSessionUnverified(false);
      setIsLoading(false);
      return;
    }

    let userSession: UserSession | null | undefined;
    try {
      userSession = await getCurrentUser(sessionToken);
    } catch (error) {
      // Only a 401 (null) ends the session. A dropped request, a restarting server or a reload
      // that aborts this check says nothing about it.
      console.error('Failed to verify session:', error);
    }
    if (id !== attempt.current) {
      if (userSession) restoreMediaCookies(sessionToken);
      return;
    }

    const stored = storedSessionToken();
    if (stored !== sessionToken) {
      // This answer is about a session no longer stored.
      followStorage(stored);
      return;
    }

    setSessionUnverified(userSession === undefined);
    if (userSession) {
      setCurrentUser(userSession.user);
    } else if (userSession === null) {
      setCurrentUser(null);
      setSessionToken(null);
      removeSessionToken();
      disconnectSocket('/encounter');
    }
    setIsLoading(false);
  }, [sessionToken, nextAttempt, followStorage]);

  useEffect(() => {
    void checkSession();
    return cancelCheck;
  }, [checkSession, cancelCheck]);

  useEffect(() => {
    // A late refusal from the previous workspace must not cancel a pending login.
    if (!currentUser) return;
    return onSessionRefused(() => void checkSession());
  }, [currentUser, checkSession]);

  useEffect(() => {
    // Fires for changes made by other tabs only.
    const onStorage = () => {
      const stored = storedSessionToken();
      if (stored !== sessionToken) followStorage(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [sessionToken, followStorage]);

  const handleLogin = async (credentials: LoginDTO) => {
    const before = storedSessionToken();
    if (before === undefined) {
      setStorageError(storageMessage);
      throw new Error(storageMessage);
    }
    // Registration may have finished while another tab's session is being checked.
    // Leave that check running, or start it if the storage event hasn't arrived yet.
    // After a blocked initial read there is no previous value to compare against.
    if (token !== undefined && before !== token) {
      setSessionToken(before);
      return;
    }

    const id = nextAttempt();
    setIsLoading(true);
    setStorageError(null);
    try {
      // Let user-session set the media cookies only after we can keep the bearer.
      // A late login response must never replace another tab's cookies.
      const { session, user } = await login(credentials, 'omit');
      const stored = storedSessionToken();
      if (id !== attempt.current || stored !== before) {
        if (stored !== session.token) discardLogin(session.token);
        if (id === attempt.current) followStorage(stored);
        return;
      }

      try {
        localStorage.setItem('sessionToken', session.token);
      } catch {
        discardLogin(session.token);
        setStorageError(storageMessage);
        throw new Error(storageMessage);
      }

      setSessionUnverified(false);
      if (session.token === sessionToken) {
        setCurrentUser(user);
        setIsLoading(false);
      } else {
        // The check for this new token will finish loading before the workspace opens.
        setCurrentUser(null);
        setSessionToken(session.token);
      }
    } catch (error) {
      if (id === attempt.current) setIsLoading(false);
      throw error;
    }
  };

  const handleLogout = async () => {
    if (!sessionToken) return;

    nextAttempt();
    // Release this tab's GM workspace even if the logout request is slow.
    setCurrentUser(null);
    setSessionToken(null);
    const ownSession = storedSessionToken() === sessionToken;
    if (ownSession) removeSessionToken();
    // The encounter socket authenticated as this account; the next account gets its own.
    disconnectSocket('/encounter');
    try {
      await logout(sessionToken, ownSession ? 'include' : 'omit');
    } finally {
      if (ownSession) restoreMediaCookies(sessionToken);
    }
  };

  const refreshUser = async () => {
    if (!sessionToken) return;
    try {
      const userSession = await getCurrentUser(sessionToken);
      if (userSession) setCurrentUser(userSession.user);
    } catch (err) {
      console.error("Failed to refresh user", err);
    }
  };

  const value = {
    currentUser,
    sessionToken,
    isLoading,
    isAuthenticated: !!currentUser,
    sessionUnverified,
    storageError,
    checkSession,
    cancelCheck,
    login: handleLogin,
    logout: handleLogout,
    refreshUser,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
