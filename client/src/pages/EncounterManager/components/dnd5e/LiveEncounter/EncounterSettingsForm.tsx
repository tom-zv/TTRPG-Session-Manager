import { CAMPAIGN_AUTOMATION, type CampaignAutomation } from "shared/DTO/campaigns/types.js";
import { ENCOUNTER_SETTINGS, type CampaignSettings, type EncounterSettingsPatch } from "shared/domain/encounters/dnd5e/settings.js";
import { Button } from "src/components/Button/Button.js";
import { ToggleSwitch } from "../Shared/ToggleSwitch/ToggleSwitch.js";
import styles from "./EncounterSettingsPanel.module.css";

const rules = Object.keys(CAMPAIGN_AUTOMATION.automation) as (keyof CampaignAutomation)[];
const grave = ENCOUNTER_SETTINGS.automation.zeroHpTransfer;

export function EncounterSettingsForm({ values, change, disabled, changed }: {
  values: CampaignSettings;
  /** What differs from the applied settings, to mark its rows. */
  changed: EncounterSettingsPatch;
  change: (values: CampaignSettings) => void;
  disabled: boolean;
}) {
  const { automation, visibility: { monsterHp } } = values;
  const row = (isChanged: boolean) => isChanged ? `${styles.option} ${styles.changed}` : styles.option;
  return <>
    <h3 className={styles.sectionTitle}>Automation</h3>
    <div className={styles.rules}>
      {rules.map(rule => {
        const { label, help } = CAMPAIGN_AUTOMATION.automation[rule];
        return <ToggleSwitch key={rule} checked={automation[rule]} label={label} help={help}
          className={row(changed.automation?.[rule] !== undefined)}
          disabled={disabled} onChange={checked => change({ ...values, automation: { ...automation, [rule]: checked } })} />;
      })}
    </div>
    <h3 className={styles.sectionTitle}>Grave and player visibility</h3>
    <ToggleSwitch checked={automation.zeroHpTransfer === "auto"} label={grave.label} help={grave.help}
      className={row(changed.automation?.zeroHpTransfer !== undefined)}
      disabled={disabled} onChange={checked => change({ ...values,
        automation: { ...automation, zeroHpTransfer: checked ? "auto" : "manual" } })} />
    <div className={`${styles.line} ${styles.sight}${changed.visibility ? ` ${styles.changed}` : ""}`}>
      <strong>NPC and creature HP</strong>
      <div role="group" aria-label="HP visible to players" className={styles.choice}>
        {(["hidden", "status", "exact"] as const).map(mode =>
          <Button key={mode} size="sm" aria-pressed={monsterHp === mode} disabled={disabled}
            onClick={() => change({ ...values, visibility: { monsterHp: mode } })}>
            {mode[0].toUpperCase() + mode.slice(1)}
          </Button>)}
      </div>
    </div>
    <div className={styles.preview} role="group" aria-label="Player preview">
      <small>Player preview</small>
      <span aria-hidden="true">17</span>
      <svg className={styles.previewMark} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" focusable="false">
        <path d="M3 6l5 5 4-8 4 8 5-5-2 11H5zM5 20h14M12 12v2" />
      </svg>
      <strong>Scout</strong>
      {monsterHp === "status" && <span className={styles.previewState}>Bloodied</span>}
      {monsterHp === "exact" && <span className={styles.previewState}>HP 8/20 · AC 14</span>}
    </div>
    <small className={monsterHp === "exact" ? styles.warn : undefined}>
      {monsterHp === "hidden" && "Players see no HP or status, including in the grave. "}
      {monsterHp === "status" && "Players see Healthy, Bloodied or Down. "}
      Exact can reveal HP, AC, temporary HP, death saves and the stat block.
      A disguise still hides the stat block, portrait and identifying links. PCs always show exact HP.
    </small>
  </>;
}
