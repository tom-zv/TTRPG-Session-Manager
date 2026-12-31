import { mageFeats } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { usePcSheetAdapter } from "../adapter.js";
import styles from "../wizard/Wizard.module.css";

/** What the Warcraft General feats add to a roll. The table applies it. */
export function MageFeats() {
  const { sheet } = usePcSheetAdapter();
  const { clearcasting, frost, streak } = mageFeats(sheet.build);
  if (!clearcasting && !frost && !streak) return null;
  return (
    <details className={styles.disclosure}>
      <summary>Mage feats</summary>
      <div className={styles.stack}>
        {clearcasting && <>
          <p>Clearcasting · When a spell attack scores a Critical Hit, use your Reaction to cast an Action cantrip.</p>
          <p>Force Adept · Treat any 1s on a Force spell’s damage dice as 2s.</p>
        </>}
        {frost && <p>Cold spells ignore Resistance. Frostbite · Cold damage to a Restrained creature deals {sheet.calculated.proficiency}d4 more.</p>}
        {streak && <p>Fire spells ignore Resistance and set creatures burning for 1d4 Fire each turn. More Fire damage adds 1d4.</p>}
      </div>
    </details>
  );
}
