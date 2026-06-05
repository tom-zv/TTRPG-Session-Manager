import { Link, NavLink } from 'react-router-dom';
import { GiDiceTwentyFacesTwenty } from 'react-icons/gi';
import styles from './NavBar.module.css';
import UserMenu from './UserMenu.js';
import CampaignSwitcher from './CampaignSwitcher.js';

const NavBar = ({ isGm }: { isGm: boolean }) => {
  // The Encounter tab opens the selected campaign; the section resolves that campaign itself.
  // Campaigns have no tab: a GM reaches them through the campaign switcher or Home.
  const tabs = isGm
    ? [
      { path: '/sound-manager', label: 'Sound Manager' },
      { path: '/encounter-manager', label: 'Encounter Manager' },
      { path: '/compendium', label: 'Compendium' },
      { path: '/notes', label: 'Notes' },
    ]
    : [
      { path: '/encounter-manager', label: 'Encounter' },
      { path: '/compendium', label: 'Compendium' },
    ];

  const brand = (
    <>
      <GiDiceTwentyFacesTwenty className={styles.brandMark} aria-hidden="true" />
      <span className={styles.brandName}>Session Manager</span>
    </>
  );

  return (
    <nav className={styles.navBar} aria-label="Main">
      <div className={styles.container}>
        {/* Home belongs to the GM; a player's app has no home page. */}
        {isGm ? (
          <Link to="/" className={styles.brand} aria-label="Home">{brand}</Link>
        ) : (
          <span className={styles.brand}>{brand}</span>
        )}
        <ul className={styles.tabs}>
          {tabs.map(tab => (
            <li key={tab.path}>
              <NavLink to={tab.path} className={({ isActive }) => (isActive ? `${styles.tab} ${styles.active}` : styles.tab)}>
                {tab.label}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className={styles.actions}>
          <CampaignSwitcher isGm={isGm} />
          <UserMenu />
        </div>
      </div>
    </nav>
  );
};

export default NavBar;
