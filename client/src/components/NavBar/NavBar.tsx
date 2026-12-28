import { Link, NavLink } from 'react-router-dom';
import { GiDiceTwentyFacesTwenty } from 'react-icons/gi';
import { FiExternalLink, FiImage, FiSearch } from 'react-icons/fi';
import { useSelectedCampaign } from 'src/app/contexts/CampaignSelectionContext.js';
import { useKeyboardShortcutsContext } from 'src/app/contexts/KeyboardShortcutsContext.js';
import { formatBindingTokens } from 'src/services/keyboard/shortcuts.js';
import styles from './NavBar.module.css';
import { useGallery, useUnreadCount } from "src/pages/Gallery/index.js";
import UserMenu from './UserMenu.js';
import CampaignSwitcher from './CampaignSwitcher.js';

/**
 * The selected campaign's shared Drive folder, when the GM set one. It opens in Drive, which decides
 * who can see the folder; the app never reads it. A switch shows the new campaign's link or none.
 */
const DriveLink = () => {
  const campaign = useSelectedCampaign();
  if (!campaign?.driveUrl) return null;
  return (
    <a
      className={styles.driveLink}
      href={campaign.driveUrl}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${campaign.name} Drive folder (opens in a new tab)`}
      title={`${campaign.name} Drive folder`}
    >
      <FiExternalLink aria-hidden="true" />
      <span className={styles.driveText}>Drive</span>
    </a>
  );
};

const NavBar = ({ isGm, onQuickOpen }: { isGm: boolean; onQuickOpen?: () => void }) => {
  const { openPanel, scope } = useGallery();
  const unread = useUnreadCount();
  const shortcuts = useKeyboardShortcutsContext();
  // The Encounter tab opens the selected campaign; the section resolves that campaign itself.
  // Campaigns have no tab: a GM reaches them through the campaign switcher or Home.
  const tabs = isGm
    ? [
      { path: '/sound-manager', label: 'Sound Manager', keyHint: 'g then s', ariaShortcut: 'g s' },
      { path: '/encounter-manager', label: 'Encounter Manager', keyHint: 'g then e', ariaShortcut: 'g e' },
      { path: '/compendium', label: 'Compendium', keyHint: 'g then c', ariaShortcut: 'g c' },
      { path: '/notes', label: 'Notes', keyHint: 'g then n', ariaShortcut: 'g n' },
    ]
    : [
      { path: '/encounter-manager', label: 'Encounter', keyHint: 'g then e', ariaShortcut: 'g e' },
      { path: '/compendium', label: 'Compendium', keyHint: 'g then c', ariaShortcut: 'g c' },
    ];

  tabs.push({ path: '/gallery', label: 'Gallery', keyHint: 'g then a', ariaShortcut: 'g a' });
  const brand = (
    <>
      <GiDiceTwentyFacesTwenty className={styles.brandMark} aria-hidden="true" />
      <span className={styles.brandName}>Session Manager</span>
    </>
  );

  return (
    <nav className={styles.navBar} aria-label="Main" data-player-nav={!isGm || undefined}>
      <div className={styles.container}>
        {/* Home belongs to the GM; a player's app has no home page. */}
        {isGm ? (
          <Link
            to="/"
            className={styles.brand}
            aria-label="Home"
            title="Home (g then h)"
            aria-keyshortcuts="g h"
          >
            {brand}
          </Link>
        ) : (
          <span className={styles.brand}>{brand}</span>
        )}
        <ul className={styles.tabs}>
          {tabs.map(tab => (
            <li key={tab.path}>
              <NavLink
                to={tab.path}
                title={`${tab.label} (${tab.keyHint})`}
                aria-keyshortcuts={tab.ariaShortcut}
                className={({ isActive }) => (isActive ? `${styles.tab} ${styles.active}` : styles.tab)}
              >
                {tab.label}
                {tab.path === '/gallery' && unread > 0 && <span className={styles.badge} aria-label={`${unread} unread`}>{unread}</span>}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className={styles.actions}>
          <CampaignSwitcher isGm={isGm} />
          <DriveLink />
          {isGm && <button type="button" className={styles.quickOpenButton} aria-label="Share image"
            title={scope ? "Share image (g then i)" : "Choose a campaign to share images"} disabled={!scope}
            aria-keyshortcuts="g i" onClick={openPanel}>
            <FiImage aria-hidden="true" /><span className={styles.quickOpenText}>Share image</span>
          </button>}
          {onQuickOpen && (
            <button
              type="button"
              className={styles.quickOpenButton}
              onClick={onQuickOpen}
              aria-label="Quick open"
              aria-keyshortcuts="Control+K Meta+K"
              title={`Quick open (${formatBindingTokens({ key: 'k', ctrlOrMeta: true }).parts.join('+')})`}
            >
              <FiSearch aria-hidden="true" />
              <span className={styles.quickOpenText}>Quick open</span>
            </button>
          )}
          {shortcuts && (
            <button
              type="button"
              className={styles.shortcutsButton}
              onClick={shortcuts.toggleHelp}
              aria-label="Keyboard shortcuts"
              aria-keyshortcuts="?"
              title="Keyboard shortcuts (?)"
            >
              <kbd className={styles.shortcutsKey} aria-hidden="true">?</kbd>
            </button>
          )}
          <UserMenu />
        </div>
      </div>
    </nav>
  );
};

export default NavBar;
