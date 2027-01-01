import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { SessionResumeProvider, useSessionResume } from "./contexts/SessionResumeContext.js";
import { GalleryProvider } from "src/pages/Gallery/index.js";
import NavBar from '../components/NavBar/NavBar.js';
import { useHistoryButtons } from '../hooks/useHistoryButtons.js';
import { usePageTransition } from '../hooks/usePageTransition.js';
import './AppLayout.css';
import { GmSessionTeardown, withAudioSession } from './GmSessionTeardown.js';
import { AccountCacheTeardown } from './AccountCacheTeardown.js';
import { AuthProvider, useAuth } from './contexts/AuthContext.js';
import { KeyboardShortcutsProvider, useKeyboardShortcuts } from './contexts/KeyboardShortcutsContext.js';
import { ChordHud } from 'src/components/KeyboardShortcuts/ChordHud.js';
import { ShortcutsHelpDialog } from 'src/components/KeyboardShortcuts/ShortcutsHelpDialog.js';
import AuthPage from 'src/pages/auth/AuthPage.js';
import ProtectedRoute from './ProtectedRoute.js';
import { Compendium } from 'src/pages/Compendium/components/Compendium.js';
import { PlayerEncounter } from 'src/pages/EncounterManager/components/PlayerEncounter.js';
import { SheetActionProvider } from "./contexts/SheetActionContext.js";
import { CampaignSelectionProvider } from './contexts/CampaignSelectionContext.js';
import { OpenEncounterNotice } from 'src/components/OpenEncounterNotice/OpenEncounterNotice.js';
import Dialog from 'src/components/Dialog/Dialog.js';
import type { QuickOpenProps } from 'src/components/QuickOpen/QuickOpen.js';
import { emptyMemory, movedTo } from 'src/components/QuickOpen/returnPlace.js';

function SectionUnavailable() {
  return (
    <div className="page-container" role="alert">
      <p>This section could not load</p>
      <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}

// Keep the page shells in the DOM for usePageTransition. A failed import only replaces
// its own section, so the rest of the workspace (including playback) stays mounted.
function lazySection(load: () => Promise<React.ComponentType>, fallback = SectionUnavailable) {
  const Section = React.lazy(async () => ({ default: await load().catch(() => fallback) }));
  return function LazySection() {
    return <React.Suspense fallback={null}><Section /></React.Suspense>;
  };
}

const Gallery = lazySection(async () => (await import('src/pages/Gallery/components/Gallery.js')).Gallery);
const Home = lazySection(async () => (await import('src/pages/Home/components/Home.js')).Home);
const Campaigns = lazySection(async () => (await import('src/pages/Campaigns/components/Campaigns.js')).Campaigns);
const EncounterManager = lazySection(async () =>
  (await import('src/pages/EncounterManager/components/EncounterManager.js')).EncounterManager);
const SoundManager = lazySection(async () =>
  (await withAudioSession(import('src/pages/SoundManager/components/SoundManager.js'))).default);
function NotesUnavailable() {
  const unavailable = useSessionResume()?.unavailable;
  useEffect(() => { unavailable?.(); }, [unavailable]);
  return <SectionUnavailable />;
}

const Notes = lazySection(async () => (await withAudioSession(import('src/pages/Notes/components/Notes.js'))).Notes, NotesUnavailable);

type QuickOpenRequest = Pick<QuickOpenProps, 'returnFocusTo'>;

/** Holds the keys until the box is there, and says so when it cannot load. */
function QuickOpenShell({ returnFocusTo, onClose, children }: QuickOpenRequest & { onClose: () => void; children: React.ReactNode }) {
  const returnFocusRef = useRef(returnFocusTo);
  return (
    <Dialog isOpen onClose={onClose} title="Quick open" returnFocusRef={returnFocusRef} keepScrollOnReturn>
      {children}
    </Dialog>
  );
}

// Loaded on first open, so a player downloads none of it. Not through React.lazy, which holds its
// fallback for 300ms while the GM is already typing.
const loadQuickOpen = (): Promise<React.ComponentType<QuickOpenProps>> =>
  import('src/components/QuickOpen/QuickOpen.js').then(
    module => module.QuickOpen,
    () => (props: QuickOpenProps) => <QuickOpenShell {...props}><SectionUnavailable /></QuickOpenShell>,
  );

interface QuickOpenLauncherProps {
  request: QuickOpenRequest | null;
  onOpen: () => void;
  onClose: () => void;
}

/** The GM's Ctrl+K, and the box's memory of the way back while it is closed. */
const QuickOpenLauncher: React.FC<QuickOpenLauncherProps> = ({ request, onOpen, onClose }) => {
  const { pathname } = useLocation();
  const memory = useRef(emptyMemory);
  useEffect(() => {
    memory.current = movedTo(memory.current, pathname);
  }, [pathname]);

  const [Box, setBox] = useState<React.ComponentType<QuickOpenProps> | null>(null);
  const wanted = request !== null;
  useEffect(() => {
    if (wanted && !Box) void loadQuickOpen().then(loaded => setBox(() => loaded));
  }, [wanted, Box]);

  useKeyboardShortcuts({
    id: 'quick-open',
    title: 'Quick open',
    priority: 20,
    enabled: true,
    shortcuts: [{
      id: 'quick-open',
      bindings: [{ key: 'k', ctrlOrMeta: true, allowInInput: true }],
      label: 'Quick open',
      section: 'global',
      action: onOpen,
    }],
  });

  if (!request) return null;
  if (!Box) return <QuickOpenShell {...request} onClose={onClose}><p role="status">Loading…</p></QuickOpenShell>;
  return <Box {...request} memory={memory} onClose={onClose} />;
};

export function AppRoutes() {
  return (
    <>
      <GmSessionTeardown />
      <AccountCacheTeardown />
      <Routes>
        <Route path="/login" element={<AuthPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<AppLayout />}>
            <Route index element={null} />
            <Route path="sound-manager" element={null} />
            {/* AppLayout renders every section itself; these routes only make the paths match. */}
            <Route path="encounter-manager/:campaignId?/:encounterId?" element={null} />
            <Route path="campaigns" element={null} />
            <Route path="compendium" element={null} />
            <Route path="gallery" element={null} />
            <Route path="notes" element={null} />
          </Route>
        </Route>
      </Routes>
    </>
  );
}

const AppRouter: React.FC = () => (
  <AuthProvider>
    <Router><AppRoutes /></Router>
  </AuthProvider>
);

/**
 * Every section, mounted once: CSS shows and hides pages instead of unmounting them. Memoized, so a
 * URL change renders only the sections that read the URL themselves.
 */
const AppPages = React.memo(function AppPages({ isGm, userId }: { isGm: boolean; userId: number }) {
  return (
    <div className="page-wrapper">
      {isGm && (
        <SessionResumeProvider>
          <div id="home-page" className="app-page"><Home /></div>
          <div id="sound-manager-page" className="app-page"><SoundManager key={userId} /></div>
          <div id="encounter-manager-page" className="app-page"><EncounterManager key={userId} /></div>
          <div id="campaigns-page" className="app-page"><Campaigns /></div>
          <div id="notes-page" className="app-page"><Notes /></div>
        </SessionResumeProvider>
      )}
      {!isGm && <div id="encounter-manager-page" className="app-page"><PlayerEncounter /></div>}
      <div id="gallery-page" className="app-page"><Gallery /></div>
      <div id="compendium-page" className="app-page">
        <Compendium />
      </div>
    </div>
  );
});

/** The mouse's Back and Forward, for whatever the page in view and what is open over it leave to the app. */
function moveThroughHistory(direction: 'back' | 'forward') {
  const { idx } = (window.history.state ?? {}) as { idx?: number };
  if (direction === 'forward') window.history.forward();
  // The app's first entry is as far as Back goes: leaving would stop the music and any live board.
  else if (idx !== 0) window.history.back();
  return true;
}

const GlobalNavigationShortcuts: React.FC<{ isGm: boolean }> = ({ isGm }) => {
  const navigate = useNavigate();

  useKeyboardShortcuts({
    id: 'global-navigation',
    title: 'Navigation',
    priority: 0,
    enabled: true,
    shortcuts: [
      ...(isGm
        ? [
          {
            id: 'nav-home',
            bindings: [{ chord: ['g', 'h'] as const }],
            label: 'Go to Home',
            chordLabel: 'Home',
            section: 'navigation' as const,
            action: () => { navigate('/'); },
          },
          {
            id: 'nav-sound-manager',
            bindings: [{ chord: ['g', 's'] as const }],
            label: 'Go to Sound Manager',
            chordLabel: 'Sound',
            section: 'navigation' as const,
            action: () => { navigate('/sound-manager'); },
          },
        ]
        : []),
      {
        id: 'nav-encounter-manager',
        bindings: [{ chord: ['g', 'e'] as const }],
        label: isGm ? 'Go to Encounter Manager' : 'Go to Encounter',
        chordLabel: isGm ? 'Encounters' : 'Encounter',
        section: 'navigation',
        action: () => { navigate('/encounter-manager'); },
      },
      {
        id: 'nav-compendium',
        bindings: [{ chord: ['g', 'c'] as const }],
        label: 'Go to Compendium',
        chordLabel: 'Compendium',
        section: 'navigation',
        action: () => { navigate('/compendium'); },
      },
      ...(isGm
        ? [
          {
            id: 'nav-notes',
            bindings: [{ chord: ['g', 'n'] as const }],
            label: 'Go to Notes',
            chordLabel: 'Notes',
            section: 'navigation' as const,
            action: () => { navigate('/notes'); },
          },
          {
            id: 'nav-campaigns',
            bindings: [{ chord: ['g', 'm'] as const }],
            label: 'Go to Campaigns',
            chordLabel: 'Campaigns',
            section: 'navigation' as const,
            action: () => { navigate('/campaigns'); },
          },
        ]
        : []),
      {
        id: 'nav-gallery',
        bindings: [{ chord: ['g', 'a'] }],
        label: 'Go to Gallery',
        chordLabel: 'Gallery',
        section: 'navigation',
        action: () => { navigate('/gallery'); },
      },
      {
        id: 'global-help',
        bindings: [{ key: '?' }],
        label: 'Show keyboard shortcuts',
        section: 'global',
        action: () => false,
      },
    ],
  });

  return null;
};

const AppLayout: React.FC = () => {
  usePageTransition();
  useHistoryButtons('app', moveThroughHistory);
  const { currentUser } = useAuth();
  const { pathname } = useLocation();
  const isGm = currentUser?.isGm === true;
  const [quickOpen, setQuickOpen] = useState<QuickOpenRequest | null>(null);
  const openQuickOpen = useCallback(() => {
    // Taken now: the box's own field has focus by the time its dialog could ask.
    const focused = document.activeElement;
    setQuickOpen({ returnFocusTo: focused instanceof HTMLElement ? focused : null });
  }, []);
  const closeQuickOpen = useCallback(() => setQuickOpen(null), []);
  if (!currentUser) return null;
  // Player sections are available outside a live encounter.
  const section = pathname.split('/')[1];
  if (!isGm && section !== 'gallery' && section !== 'compendium' && section !== 'encounter-manager') return <Navigate to="/compendium" replace />;

  return (
    // Keyed by account: another account in this tab starts from its own stored campaign.
    <CampaignSelectionProvider key={currentUser.id} userId={currentUser.id}>
      <KeyboardShortcutsProvider>
        <GalleryProvider>
          <GlobalNavigationShortcuts isGm={isGm} />
          <div className="app-shell">
            <NavBar isGm={isGm} onQuickOpen={isGm ? openQuickOpen : undefined} />
            {!isGm && <OpenEncounterNotice />}
            <main className="app-content">
              <SheetActionProvider key={String(isGm)} isGm={isGm}>
                <AppPages isGm={isGm} userId={currentUser.id} />
              </SheetActionProvider>
            </main>
          </div>
          <ChordHud />
          <ShortcutsHelpDialog />
          {isGm && <QuickOpenLauncher request={quickOpen} onOpen={openQuickOpen} onClose={closeQuickOpen} />}
        </GalleryProvider>
      </KeyboardShortcutsProvider>
    </CampaignSelectionProvider>
  );
};

export default AppRouter;
