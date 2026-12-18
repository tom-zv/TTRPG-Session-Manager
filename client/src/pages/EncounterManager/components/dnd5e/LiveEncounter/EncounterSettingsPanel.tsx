import { useCallback, useEffect, useId, useRef, useState } from "react";
import { GiCog } from "react-icons/gi";
import { ENCOUNTER_SETTINGS, type EncounterSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { useOutsidePress } from "src/hooks/useOutsidePress.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CAMPAIGN_AUTOMATION, type CampaignAutomation, type CampaignAutomationDTO } from "shared/DTO/campaigns/types.js";
import { CampaignApiError, getCampaignAutomation, updateCampaignAutomation } from "src/api/campaignsApi.js";
import { Button } from "src/components/Button/Button.js";
import { CAMPAIGN_KEYS } from "src/api/query/keys.js";
import { overlappingWrites } from "src/api/query/overlappingWrites.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { preferenceSession, saveUserPreferences } from "src/api/userPreferencesApi.js";
import type { DnD5eEncounterActions } from "../../../services/dnd5e/DnD5eEncounterActions.js";
import { ToggleSwitch } from "../Shared/ToggleSwitch/ToggleSwitch.js";
import styles from "./EncounterSettingsPanel.module.css";

/** Header gear button that opens the encounter settings popover (GM only). */
export function EncounterSettingsPanel({ alignStart, settings, actions, canMutate, userId, campaignId }: {
  alignStart?: boolean;
  userId: number;
  campaignId: number;
  settings: EncounterSettings;
  actions: DnD5eEncounterActions;
  canMutate: boolean;
}) {
  const client = useQueryClient();
  const { currentUser, sessionToken } = useAuth();
  const popoverId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const gearRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) gearRef.current?.focus();
  }, []);

  useOutsidePress([anchorRef], () => close(false), open);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, close]);

  const saveDefaults = async () => {
    setSaving(true);
    setMessage("");
    try {
      const { visibility, automation: { zeroHpTransfer } } = settings;
      if (currentUser?.id !== userId || !sessionToken) throw new Error("Session changed. Reload before editing preferences.");
      await saveUserPreferences(client, preferenceSession(currentUser, sessionToken), { encounterDefaults: { dnd5e: { visibility, automation: { zeroHpTransfer } } } });
      setMessage("Saved for new encounters.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save defaults.");
    } finally {
      setSaving(false);
    }
  };

  const zeroHpTransfer = ENCOUNTER_SETTINGS.automation.zeroHpTransfer;
  const monsterHp = ENCOUNTER_SETTINGS.visibility.monsterHp;
  const monsterHpId = `${popoverId}-monster-hp`;

  return (
    <div ref={anchorRef} className={styles.anchor}>
      <button
        ref={gearRef}
        type="button"
        className={`${styles.gearButton}${open ? ` ${styles.gearButtonOpen}` : ""}`}
        onClick={() => {
          setMessage("");
          setOpen((previous) => !previous);
        }}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label="Encounter settings"
        title="Encounter settings"
      >
        <GiCog aria-hidden="true" />
      </button>

      {open && (
        <div id={popoverId} className={styles.popover} data-align-start={alignStart} role="dialog" aria-label="Encounter settings">
          <h2 className={styles.title}>Encounter settings</h2>
          <Automation userId={userId} campaignId={campaignId} disabled={!canMutate}
            values={settings.automation} change={patch => actions.global.updateEncounterSettings({ automation: patch })} />
          <h3 className={styles.title}>Grave and visibility</h3>
          <ToggleSwitch
            checked={settings.automation.zeroHpTransfer === "auto"}
            disabled={!canMutate}
            onChange={(checked) => {
              setMessage("");
              actions.global.updateEncounterSettings({ automation: { zeroHpTransfer: checked ? "auto" : "manual" } });
            }}
            label={zeroHpTransfer.label}
            help={zeroHpTransfer.help}
          />
          <div className={styles.selectSetting}>
            <label htmlFor={monsterHpId} className={styles.selectLabel}>{monsterHp.label}</label>
            <select
              id={monsterHpId}
              value={settings.visibility.monsterHp}
              disabled={!canMutate}
              onChange={(event) => {
                setMessage("");
                const value = monsterHp.values.find((candidate) => candidate === event.target.value);
                if (value) actions.global.updateEncounterSettings({ visibility: { monsterHp: value } });
              }}
            >
              {monsterHp.values.map((value) => (
                <option key={value} value={value}>{monsterHp.valueLabels[value]}</option>
              ))}
            </select>
            <small className={styles.selectHelp}>{monsterHp.help}</small>
          </div>
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.saveButton}
              disabled={!canMutate || saving}
              onClick={() => void saveDefaults()}
            >
              {saving ? "Saving…" : "Save as my defaults"}
            </button>
            <span role="status" className={styles.message}>{message}</span>
          </div>
        </div>
      )}
    </div>
  );
}

type Rule = keyof CampaignAutomation;
const rules = Object.keys(CAMPAIGN_AUTOMATION.automation) as Rule[];
const beginWrite = overlappingWrites();

type AutomationProps = {
  userId: number;
  campaignId: number;
  values: Partial<CampaignAutomation>;
  disabled: boolean;
  change: (patch: Partial<CampaignAutomation>) => void;
};

function Automation({ userId, campaignId, values, disabled, change }: AutomationProps) {
  const [campaign, setCampaign] = useState(false);
  const client = useQueryClient();
  const queryKey = CAMPAIGN_KEYS.automation(userId, campaignId);
  const query = useQuery({
    queryKey, queryFn: ({ signal }) => getCampaignAutomation(campaignId, signal),
    enabled: campaign, refetchOnMount: "always", staleTime: 0, retry: false,
  });
  const [draft, setDraft] = useState<{ opening: CampaignAutomationDTO; edits: Partial<CampaignAutomation> }>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const opening = draft?.opening ?? query.data;
  const ready = query.isSuccess && query.isFetchedAfterMount && !query.isFetching;
  const current = campaign ? { ...opening?.automation, ...draft?.edits } : values;

  function edit(rule: Rule, checked: boolean) {
    if (!campaign) return change({ [rule]: checked });
    if (!opening) return;
    setMessage("");
    const edits = { ...draft?.edits, [rule]: checked };
    if (checked === opening.automation[rule]) delete edits[rule];
    setDraft(Object.keys(edits).length ? { opening, edits } : undefined);
  }

  async function refresh() {
    const fresh = await query.refetch();
    if (fresh.isSuccess && draft) {
      setDraft(previous => previous && { ...previous, opening: fresh.data });
      setMessage("Campaign defaults changed. Review your edits and save again.");
    }
  }

  async function save() {
    if (!draft || saving || !ready) return;
    setMessage("");
    setSaving(true);
    const write = beginWrite(client, campaignId);
    try {
      const result = await updateCampaignAutomation({
        campaignId: draft.opening.campaignId, expectedRevision: draft.opening.revision, automation: draft.edits,
      });
      await client.cancelQueries({ queryKey });
      client.setQueryData<CampaignAutomationDTO>(queryKey, old => old && old.revision > result.revision ? old : result);
      setDraft(undefined);
      setMessage("Saved for new encounters in this campaign.");
    } catch (error) {
      if (error instanceof CampaignApiError && error.status === 409) await refresh();
      else setMessage(error instanceof Error ? error.message : "Could not save campaign defaults.");
    } finally {
      write.finish();
      if (write.hasOverlap()) await client.invalidateQueries({ queryKey });
      setSaving(false);
    }
  }

  return <>
    <div className={styles.scope}>
      <Button size="sm" aria-pressed={!campaign} onClick={() => setCampaign(false)}>This encounter</Button>
      <Button size="sm" aria-pressed={campaign} onClick={() => setCampaign(true)}>Campaign defaults</Button>
    </div>
    <small className={styles.selectHelp}>{campaign
      ? "Applies only to new encounters in this campaign."
      : "Changes take effect here. Existing checks and condition links stay in place."}</small>
    {campaign && query.isError && <div role="alert">
      Could not load campaign defaults. <Button size="sm" onClick={() => void refresh()}>Reload</Button>
    </div>}
    {campaign && !ready && !query.isError && <span role="status">Loading campaign defaults…</span>}
    {(!campaign || ready || draft) && rules.map(rule => {
      const { label, help, defaultValue } = CAMPAIGN_AUTOMATION.automation[rule];
      return <ToggleSwitch key={rule} checked={current[rule] ?? defaultValue} label={label} help={help}
        disabled={disabled || (campaign && (!ready || saving))} onChange={checked => edit(rule, checked)} />;
    })}
    {campaign && <div className={styles.footer}>
      <Button size="sm" disabled={disabled || !ready || !draft || saving} onClick={() => void save()}>
        Save campaign defaults
      </Button>
      <span role="status" className={styles.message}>{message}</span>
    </div>}
  </>;
}
