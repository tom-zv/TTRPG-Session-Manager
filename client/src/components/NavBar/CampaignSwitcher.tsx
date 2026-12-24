import React, { useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { BiChevronDown } from 'react-icons/bi';
import { FiCheck, FiPlus, FiSettings } from 'react-icons/fi';
import { useOutsidePress } from 'src/hooks/useOutsidePress.js';
import { CAMPAIGN_KEYS } from 'src/api/query/keys.js';
import { useJoinableCampaigns, useJoinCampaign, useReadWhileShown } from 'src/api/query/useCampaignQueries.js';
import { useAuth } from 'src/app/contexts/AuthContext.js';
import { useCampaignSelection } from 'src/app/contexts/CampaignSelectionContext.js';
import { useKeyboardShortcuts } from 'src/app/contexts/KeyboardShortcutsContext.js';
import styles from './CampaignSwitcher.module.css';

/**
 * The shell's campaign menu, and for a GM the way into campaign administration. Choosing records
 * the campaign for this account in this browser. A player also joins other campaigns here.
 */
const CampaignSwitcher = ({ isGm }: { isGm: boolean }) => {
  const { campaigns, error, selected, select } = useCampaignSelection();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const joinable = useJoinableCampaigns(open && !isGm);
  const join = useJoinCampaign();
  const userId = useAuth().currentUser?.id ?? 0;
  // The GM may have added this player to a campaign since the last read.
  useReadWhileShown(open && !isGm, [CAMPAIGN_KEYS.list(userId)]);

  const menuItems = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    // Focus starts on the current campaign, or on the first entry.
    const items = menuItems();
    (items.find(item => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  }, [open]);
  useOutsidePress([rootRef], () => setOpen(false), open);

  const canOpenSwitcher = Boolean(campaigns || error) && (isGm || !error);
  useKeyboardShortcuts({
    id: 'global-campaign-switcher',
    title: 'Navigation',
    priority: 1,
    enabled: canOpenSwitcher,
    shortcuts: [
      {
        id: 'open-campaign-switcher',
        bindings: [{ key: 'c', shift: true }],
        label: 'Switch campaign',
        section: 'navigation',
        action: () => {
          setOpen(true);
        },
      },
    ],
  });

  if (!isGm && error) return <span className={styles.note} role="status">Campaigns unavailable</span>;
  if (!campaigns && !error) return null;

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const choose = (campaignId: number) => {
    if (campaignId !== selected?.id) select(campaignId);
    close();
  };

  const joinAndChoose = async (campaignId: number) => {
    try {
      await join.mutateAsync(campaignId);
    } catch {
      return; // The menu stays open with the error.
    }
    choose(campaignId);
  };

  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    const items = menuItems();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const focusAt = (next: number) => items[(next + items.length) % items.length]?.focus();
    switch (event.key) {
      case 'ArrowDown': focusAt(index + 1); break;
      case 'ArrowUp': focusAt(index - 1); break;
      case 'Home': focusAt(0); break;
      case 'End': focusAt(items.length - 1); break;
      case 'Escape': close(); break;
      case 'Tab': setOpen(false); return;
      default: return;
    }
    event.preventDefault();
  };

  const label = selected?.name
    ?? (error ? 'Unavailable' : campaigns?.length === 0 ? 'No campaign' : 'Choose a campaign');
  const managing = pathname.split('/')[1] === 'campaigns';

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.trigger} ${managing ? styles.managing : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-keyshortcuts="Shift+C"
        title="Switch campaign (Shift+C)"
        onClick={() => setOpen(value => !value)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className={styles.text}>
          <span className={styles.kicker}>Campaign</span>{' '}
          <span className={styles.name}>{label}</span>
        </span>
        <BiChevronDown className={styles.chevron} aria-hidden="true" />
      </button>

      {open && (
        <div id={menuId} ref={menuRef} role="menu" aria-label="Campaigns" tabIndex={-1} className={styles.menu} onKeyDown={onMenuKeyDown}>
          {error && <p className={styles.menuNote}>Campaigns could not be loaded.</p>}
          {campaigns && campaigns.length > 0 && (
            <div role="group" aria-label="Switch campaign">
              <p className={styles.menuHeading} aria-hidden="true">Switch campaign</p>
              {campaigns.map(campaign => {
                const current = campaign.id === selected?.id;
                const players = campaign.memberCount;
                return (
                  <button
                    key={campaign.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    tabIndex={-1}
                    className={styles.item}
                    onClick={() => choose(campaign.id)}
                  >
                    <span className={styles.itemName} title={campaign.name}>{campaign.name}</span>
                    {players !== undefined && (
                      <span className={styles.itemMeta}>{players} {players === 1 ? 'player' : 'players'}</span>
                    )}
                    <FiCheck className={styles.check} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          {!isGm && (
            <>
              {campaigns && campaigns.length > 0 && <div role="separator" className={styles.separator} />}
              <div role="group" aria-label="Join a campaign">
                <p className={styles.menuHeading} aria-hidden="true">Join a campaign</p>
                {joinable.error && <p className={styles.menuNote}>Campaigns to join could not be loaded.</p>}
                {join.error && <p className={styles.menuNote} role="alert">{join.error.message}</p>}
                {!joinable.data && !joinable.error && <p className={styles.menuHint}>Loading…</p>}
                {joinable.data?.length === 0 && <p className={styles.menuHint}>No other campaigns.</p>}
                {joinable.data?.map(campaign => (
                  <button
                    key={campaign.id}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className={styles.item}
                    disabled={join.isPending}
                    aria-label={`Join ${campaign.name}`}
                    onClick={() => { void joinAndChoose(campaign.id); }}
                  >
                    <FiPlus className={styles.itemIcon} aria-hidden="true" />
                    <span className={styles.itemName} title={campaign.name}>{campaign.name}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {isGm && (
            <>
              {campaigns && campaigns.length > 0 && <div role="separator" className={styles.separator} />}
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={styles.item}
                onClick={() => {
                  setOpen(false);
                  navigate('/campaigns');
                }}
              >
                <FiSettings className={styles.itemIcon} aria-hidden="true" />
                <span className={styles.itemName}>
                  {campaigns?.length === 0 ? 'Create a campaign' : 'Manage campaigns'}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default CampaignSwitcher;
