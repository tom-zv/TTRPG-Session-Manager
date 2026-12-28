import React, { useState, useRef, useEffect } from 'react';
import { useOutsidePress } from 'src/hooks/useOutsidePress.js';
import { AiDialog } from 'src/ai/index.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import { BiChevronDown } from "react-icons/bi";
import { ChangePasswordDialog } from './ChangePasswordDialog.js';
import styles from './UserMenu.module.css';

const UserMenu: React.FC = () => {
  const { currentUser, logout } = useAuth();
  const [isOpen, setIsOpen] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [settingUpAi, setSettingUpAi] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useOutsidePress([menuRef], () => setIsOpen(false), isOpen);

  // Escape closes the menu; focus goes back to the trigger when it was in the menu or on it.
  useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (menuRef.current?.contains(document.activeElement)) triggerRef.current?.focus();
      setIsOpen(false);
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen]);

  const handleLogout = async () => {
    try {
      await logout();
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  if (!currentUser) {
    return null;
  }

  return (
    <div className={styles.container} ref={menuRef}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        aria-haspopup="true"
        aria-label={currentUser.username}
        title={currentUser.username}
      >
        <span className={styles.avatar} aria-hidden="true">{currentUser.username.slice(0, 1)}</span>
        <span className={styles.accountName}>{currentUser.username}</span> <BiChevronDown aria-hidden="true" />
      </button>

      {isOpen && (
        <div className={styles.dropdown}>
          <div className={styles.userInfo}>
            <p className={styles.username}>{currentUser.username}</p>
            <p className={styles.role}>{currentUser.isGm ? 'Dungeon Master' : 'Player'}</p>
          </div>
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => { setIsOpen(false); setChangingPassword(true); }}
          >
            Change password
          </button>
          {currentUser.isGm && (
            <button
              type="button"
              className={styles.menuItem}
              onClick={() => { setIsOpen(false); setSettingUpAi(true); }}
            >
              AI
            </button>
          )}
          <button type="button" className={styles.menuItem} onClick={handleLogout}>
            Logout
          </button>
        </div>
      )}
      {settingUpAi && currentUser.isGm && (
        <AiDialog userId={currentUser.id} returnFocusRef={triggerRef} onClose={() => setSettingUpAi(false)} />
      )}
      {changingPassword && (
        <ChangePasswordDialog
          username={currentUser.username}
          returnFocusRef={triggerRef}
          onClose={() => setChangingPassword(false)}
        />
      )}
    </div>
  );
};

export default UserMenu;
