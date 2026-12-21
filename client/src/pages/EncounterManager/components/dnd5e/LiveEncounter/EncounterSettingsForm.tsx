import { CAMPAIGN_AUTOMATION, type CampaignAutomation } from "shared/DTO/campaigns/types.js";
import { ENCOUNTER_SETTINGS, type CampaignSettings } from "shared/domain/encounters/dnd5e/settings.js";
import { Button } from "src/components/Button/Button.js";
import { ToggleSwitch } from "../Shared/ToggleSwitch/ToggleSwitch.js";
import styles from "./EncounterSettingsPanel.module.css";

const rules = Object.keys(CAMPAIGN_AUTOMATION.automation) as (keyof CampaignAutomation)[];
const grave = ENCOUNTER_SETTINGS.automation.zeroHpTransfer;

export function EncounterSettingsForm({ values, change, disabled }: {
  values: CampaignSettings;
  change: (values: CampaignSettings) => void;
  disabled: boolean;
}) {
  const { automation, visibility: { monsterHp } } = values;
  return <>
    <div className={styles.rules}>
      {rules.map(rule => {
        const { label, help } = CAMPAIGN_AUTOMATION.automation[rule];
        return <ToggleSwitch key={rule} checked={automation[rule]} label={label} help={help}
          disabled={disabled} onChange={checked => change({ ...values, automation: { ...automation, [rule]: checked } })} />;
      })}
    </div>
    <ToggleSwitch checked={automation.zeroHpTransfer === "auto"} label={grave.label} help={grave.help}
      disabled={disabled} onChange={checked => change({ ...values,
        automation: { ...automation, zeroHpTransfer: checked ? "auto" : "manual" } })} />
    <div className={styles.line}>
      <strong>NPC and creature HP</strong>
      <div role="group" aria-label="HP visible to players" className={styles.scope}>
        {(["hidden", "status", "exact"] as const).map(mode =>
          <Button key={mode} size="sm" aria-pressed={monsterHp === mode} disabled={disabled}
            onClick={() => change({ ...values, visibility: { monsterHp: mode } })}>
            {mode[0].toUpperCase() + mode.slice(1)}
          </Button>)}
      </div>
    </div>
    <div className={styles.preview} role="group" aria-label="Player preview">
      <small>Player preview</small>
      <strong>Scout</strong>
      {monsterHp === "status" && <span>Bloodied</span>}
      {monsterHp === "exact" && <span>HP 8/20 · AC 14</span>}
    </div>
    <small>
      {monsterHp === "hidden" && "Players see no HP or status, including in the grave. "}
      {monsterHp === "status" && "Players see Healthy, Bloodied or Down. "}
      Exact can reveal HP, AC, temporary HP, death saves and the stat block.
      A disguise still hides the stat block, portrait and identifying links. PCs always show exact HP.
    </small>
  </>;
}
