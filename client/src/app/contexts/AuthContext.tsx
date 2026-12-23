import React, { createContext, useCallback, useState, useEffect, useContext, useRef } from 'react';
import { getCurrentUser, login, logout } from 'src/api/authApi.js'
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
  /** Checks the stored session again. */
  checkSession: () => Promise<void>;
  /** Drops the answer of a check still under way. The stored session stays. */
  cancelCheck: () => void;
  login: (credentials: LoginDTO) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(
    localStorage.getItem('sessionToken')
  );
  const [isLoading, setIsLoading] = useState(true);
  const [sessionUnverified, setSessionUnverified] = useState(false);

  // Each check, login and logout takes a number. An answer to an older one changes nothing.
  const attempt = useRef(0);
  const nextAttempt = useCallback(() => ++attempt.current, []);
  const cancelCheck = useCallback(() => { nextAttempt(); }, [nextAttempt]);

  /** Another tab signed in or out: leave this account at once, then check what is stored now. */
  const followStorage = useCallback((stored: string | null) => {
    nextAttempt();
    setCurrentUser(null);
    setSessionUnverified(false);
    setIsLoading(true);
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
    if (id !== attempt.current) return;

    const stored = localStorage.getItem('sessionToken');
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
      localStorage.removeItem('sessionToken');
    }
    setIsLoading(false);
  }, [sessionToken, nextAttempt, followStorage]);

  useEffect(() => {
    void checkSession();
    return cancelCheck;
  }, [checkSession, cancelCheck]);

  useEffect(() => onSessionRefused(() => void checkSession()), [checkSession]);

  useEffect(() => {
    // Fires for changes made by other tabs only.
    const onStorage = () => {
      const stored = localStorage.getItem('sessionToken');
      if (stored !== sessionToken) followStorage(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [sessionToken, followStorage]);

  const handleLogin = async (credentials: LoginDTO) => {
    const id = nextAttempt();
    setIsLoading(true);
    try {
      const userSession = await login(credentials);
      // The login just sent wins over anything that happened meanwhile. Other tabs follow the storage.
      nextAttempt();
      setSessionUnverified(false);
      setCurrentUser(userSession.user);
      setSessionToken(userSession.session.token);
      localStorage.setItem('sessionToken', userSession.session.token);
      setIsLoading(false);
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
    if (localStorage.getItem('sessionToken') === sessionToken) localStorage.removeItem('sessionToken');
    // The encounter socket authenticated as this account; the next account gets its own.
    disconnectSocket('/encounter');
    await logout(sessionToken);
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