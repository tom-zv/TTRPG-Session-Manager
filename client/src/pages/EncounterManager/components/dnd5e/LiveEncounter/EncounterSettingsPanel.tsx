import { useEffect, useRef, useState } from "react";
import { GiCog } from "react-icons/gi";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { Button } from "src/components/Button/Button.js";
import { ConfirmDialog } from "src/components/ConfirmDialog/ConfirmDialog.js";
import Dialog from "src/components/Dialog/Dialog.js";
import { EncounterSettingsForm } from "./EncounterSettingsForm.js";
import { useEncounterSettingsDrafts, type SettingsProps } from "./useEncounterSettingsDrafts.js";
import styles from "./EncounterSettingsPanel.module.css";

/** With `menu`, the Encounter menu opens the dialog and gets focus back; there is no gear of its own. */
export type SettingsMenu = { open: boolean; close: () => void; returnTo: React.RefObject<HTMLButtonElement | null> };

export function EncounterSettingsPanel({ menu, ...props }: SettingsProps & { menu?: SettingsMenu; encounterName?: string }) {
  const { currentUser, sessionToken } = useAuth();
  const [opening, setOpening] = useState<string>();
  const gear = useRef<HTMLButtonElement>(null);
  const authorized = currentUser?.isGm && currentUser.id === props.userId && sessionToken;
  if (opening && (!authorized || opening !== sessionToken)) setOpening(undefined);
  if (menu && authorized) {
    if (menu.open && !opening) setOpening(sessionToken);
    else if (!menu.open && opening) setOpening(undefined);
  }
  if (!authorized) return null;
  if (menu) return opening && opening === sessionToken
    ? <SettingsDialog {...props} token={opening} gear={menu.returnTo} close={menu.close} /> : null;
  return <>
    <button ref={gear} type="button" className={styles.gearButton} aria-expanded={opening === sessionToken}
      aria-haspopup="dialog" aria-label="Encounter settings" title="Encounter settings"
      onClick={() => setOpening(sessionToken)}>
      <GiCog aria-hidden="true" />
    </button>
    {opening && opening === sessionToken && <SettingsDialog {...props} token={opening}
      gear={gear} close={() => setOpening(undefined)} />}
  </>;
}

function SettingsDialog({ token, gear, close, encounterName, ...props }: SettingsProps & {
  encounterName?: string;
  token: string;
  gear: React.RefObject<HTMLButtonElement | null>;
  close: () => void;
}) {
  const [discard, setDiscard] = useState(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const check = () => setExpired(localStorage.getItem("sessionToken") !== token);
    window.addEventListener("storage", check);
    return () => window.removeEventListener("storage", check);
  }, [token]);
  const { campaign, setCampaign, live, defaults, active, saving, disabled, applying, awaiting, query, apply, copy, reread, readFailed } =
    useEncounterSettingsDrafts(props, token);
  const dirty = live.dirty || defaults.dirty;
  function requestClose() {
    if (saving) return;
    if (dirty) setDiscard(true);
    else close();
  }
  const reveal = !campaign && live.patch.visibility?.monsterHp === "exact";
  const stale = expired || localStorage.getItem("sessionToken") !== token;
  const message = campaign || live.dirty ? active.message : "";
  return <Dialog isOpen title="Encounter settings" className={styles.dialog} onClose={requestClose} returnFocusRef={gear}>
    <nav className={styles.tabs} aria-label="Settings scope">
      {[false, true].map(tab =>
        <button key={String(tab)} type="button" aria-pressed={campaign === tab} onClick={() => setCampaign(tab)}>
          {tab ? "Campaign defaults" : "This encounter"}
          {(tab ? defaults : live).dirty && <><span className="visually-hidden"> · Unsaved</span>
            <i className={styles.dot} aria-hidden="true" /></>}
        </button>)}
    </nav>
    <div className={styles.body} key={String(campaign)}>
      <div className={styles.line}>
        <div>
          {!campaign && encounterName && <strong>{encounterName}</strong>}
          <small>{campaign ? "For new encounters created by any GM in this campaign. Existing encounters stay unchanged."
            : "Only this encounter changes. Existing checks and condition links stay in place."}</small>
        </div>
        {campaign && <button type="button" className={styles.minor} disabled={disabled || stale} onClick={copy}>Copy from this encounter</button>}
      </div>
      {stale ? <div role="alert">Session changed. Reload the page.</div>
        : campaign && query.isError ? <div role="alert">Could not load campaign defaults.{" "}
          <Button size="sm" onClick={() => void query.refetch()}>Reload</Button>
        </div> : <>
          {campaign && query.isFetching && <span role="status">Loading campaign defaults…</span>}
          {active.values && <EncounterSettingsForm values={active.values} changed={active.patch} change={active.change}
            disabled={disabled} />}
        </>}
    </div>
    <footer className={styles.footer}>
      <small role="status" data-tone={active.dirty || reveal ? "warn" : message ? "ok" : undefined}>{stale ? null : saving ? "Applying…"
        : awaiting && !campaign ? (readFailed ? "No reply. The board could not be read. Your edits are kept." : "No reply. Reading the board again…")
        : !campaign && !props.canMutate ? "This encounter is read-only."
        : message || (reveal ? "Players will see exact details immediately."
          : active.dirty ? "Unsaved changes" : dirty ? "Unsaved changes in the other view." : "No unsaved changes")}</small>
      {awaiting && !campaign && readFailed && <Button size="sm" onClick={reread}>Read the board again</Button>}
      <Button size="sm" variant="ghost" disabled={!active.dirty || saving} onClick={active.revert}>Revert</Button>
      <Button size="sm" variant="primary" disabled={applying || stale || !active.dirty} onClick={() => {
        if (localStorage.getItem("sessionToken") !== token) setExpired(true);
        else void apply();
      }}>
        {campaign ? "Apply campaign defaults" : reveal ? "Apply & reveal exact details" : "Apply to encounter"}
      </Button>
    </footer>
    <ConfirmDialog isOpen={discard} title="Discard unsaved changes?" danger
      message="All unsaved settings in both views will be lost." confirmLabel="Discard changes"
      cancelLabel="Keep editing" onCancel={() => setDiscard(false)} onConfirm={close} />
  </Dialog>;
}
