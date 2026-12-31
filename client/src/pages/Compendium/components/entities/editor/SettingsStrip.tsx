import React from "react";
import { ENTITY_SETTINGS, type EntitySettings } from "shared/domain/encounters/dnd5e/settings.js";
import { useActiveEdit } from "./EntityEditContext.js";
import { withSetting } from "./model/settingsPatch.js";
import styles from "./EntityEditor.module.css";

type SettingPath = { group: keyof typeof ENTITY_SETTINGS; key: string; label: string; help: string };

const REACTIONS = ENTITY_SETTINGS.combat.reactions;
const FLAGS_FOR_NPC: readonly SettingPath[] = [
  { group: "compendium", key: "featured", ...ENTITY_SETTINGS.compendium.featured },
  { group: "combat", key: "deathSaves", ...ENTITY_SETTINGS.combat.deathSaves },
];

const readFlag = (settings: EntitySettings | undefined, { group, key }: SettingPath): boolean =>
  (settings?.[group] as Record<string, unknown> | undefined)?.[key] === true;

/**
 * The behaviour settings that apply to the role being edited. A change is a draft edit (Undo
 * reverses it); Save sends only the changed settings, so toggles made elsewhere are kept.
 */
export const SettingsStrip: React.FC = () => {
  const edit = useActiveEdit();
  const { role, settings } = edit.draft;
  // PCs have none: their party is chosen per campaign, on the Campaigns page.
  if (role === "pc") return null;
  const flags = role === "npc" ? FLAGS_FOR_NPC : [];
  const change = (group: SettingPath["group"], key: string, value: boolean | number) => {
    // The open editor commits first; an invalid one keeps the change from applying.
    if (edit.open(() => null)) edit.commit({ settings: withSetting(settings ?? undefined, group, key, value) });
  };

  return (
    <fieldset className={styles.settingsStrip}>
      <legend className="visually-hidden">Behaviour settings</legend>
      {flags.map(setting => (
        <label key={`${setting.group}.${setting.key}`} title={setting.help}>
          <input
            type="checkbox"
            checked={readFlag(settings, setting)}
            onChange={event => change(setting.group, setting.key, event.target.checked)}
          />{" "}
          {setting.label}
        </label>
      ))}
      <label title={REACTIONS.help}>
        {REACTIONS.label}{" "}
        <select value={settings?.combat?.reactions ?? REACTIONS.defaultValue} onChange={event => change("combat", "reactions", Number(event.target.value))}>
          {Array.from({ length: REACTIONS.max }, (_, index) => <option key={index} value={REACTIONS.min + index}>{REACTIONS.min + index}</option>)}
        </select>
      </label>
    </fieldset>
  );
};
