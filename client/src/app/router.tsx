import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import NavBar from '../components/NavBar/NavBar.js';
import { usePageTransition } from '../hooks/usePageTransition.js';
import './AppLayout.css';
import { GmSessionTeardown, withAudioSession } from './GmSessionTeardown.js';
import { AuthProvider, useAuth } from './contexts/AuthContext.js';
import { KeyboardShortcutsProvider, useKeyboardShortcuts } from './contexts/KeyboardShortcutsContext.js';
import { ChordHud } from 'src/components/KeyboardShortcuts/ChordHud.js';
import { ShortcutsHelpDialog } from 'src/components/KeyboardShortcuts/ShortcutsHelpDialog.js';
import AuthPage from 'src/pages/auth/AuthPage.js';
import ProtectedRoute from './ProtectedRoute.js';
import { Compendium } from 'src/pages/Compendium/components/Compendium.js';
import { PlayerEncounter } from 'src/pages/EncounterManager/components/PlayerEncounter.js';
import { CampaignSelectionProvider } from './contexts/CampaignSelectionContext.js';
import { OpenEncounterNotice } from 'src/components/OpenEncounterNotice/OpenEncounterNotice.js';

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
function lazySection(load: () => Promise<React.ComponentType>) {
  const Section = React.lazy(async () => ({ default: await load().catch(() => SectionUnavailable) }));
  return function LazySection() {
    return <React.Suspense fallback={null}><Section /></React.Suspense>;
  };
}

const Home = lazySection(async () => (await import('src/pages/Home/components/Home.js')).Home);
const Campaigns = lazySection(async () => (await import('src/pages/Campaigns/components/Campaigns.js')).Campaigns);
const EncounterManager = lazySection(async () =>
  (await import('src/pages/EncounterManager/components/EncounterManager.js')).EncounterManager);
const SoundManager = lazySection(async () =>
  (await withAudioSession(import('src/pages/SoundManager/components/SoundManager.js'))).default);
const Notes = lazySection(async () => (await withAudioSession(import('src/pages/Notes/components/Notes.js'))).Notes);

export function AppRoutes() {
  return (
    <>
      <GmSessionTeardown />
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
        <>
          <div id="home-page" className="app-page"><Home /></div>
          <div id="sound-manager-page" className="app-page"><SoundManager key={userId} /></div>
          <div id="encounter-manager-page" className="app-page"><EncounterManager key={userId} /></div>
          <div id="campaigns-page" className="app-page"><Campaigns /></div>
          <div id="notes-page" className="app-page"><Notes /></div>
        </>
      )}
      {!isGm && <div id="encounter-manager-page" className="app-page"><PlayerEncounter /></div>}
      <div id="compendium-page" className="app-page">
        <Compendium />
      </div>
    </div>
  );
});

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
  const { currentUser } = useAuth();
  const { pathname } = useLocation();
  const isGm = currentUser?.isGm === true;
  if (!currentUser) return null;
  // A player has Compendium and the Encounter destination of the selected campaign.
  const section = pathname.split('/')[1];
  if (!isGm && section !== 'compendium' && section !== 'encounter-manager') return <Navigate to="/compendium" replace />;

  return (
    // Keyed by account: another account in this tab starts from its own stored campaign.
    <CampaignSelectionProvider key={currentUser.id} userId={currentUser.id}>
      <KeyboardShortcutsProvider>
        <GlobalNavigationShortcuts isGm={isGm} />
        <div className="app-shell">
          <NavBar isGm={isGm} />
          {!isGm && <OpenEncounterNotice />}
          <main className="app-content">
            <AppPages isGm={isGm} userId={currentUser.id} />
          </main>
        </div>
        <ChordHud />
        <ShortcutsHelpDialog />
      </KeyboardShortcutsProvider>
    </CampaignSelectionProvider>
  );
};

export default AppRouter;