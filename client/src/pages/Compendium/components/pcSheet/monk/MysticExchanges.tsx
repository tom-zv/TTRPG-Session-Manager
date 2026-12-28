import type { PcBuild, PcClass, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { mysticList } from "shared/domain/encounters/dnd5e/pcMonk/mysticSpells.js";
import { classSpellList } from "../catalogAdapter.js";
import type { StopDecision } from "../build/BuildShell.js";
import { SpellChooser } from "../features/choosers/SpellChooser.js";
import type { Pick } from "../features/choosers/draft.js";
import styles from "./MysticSlotChoice.module.css";

type Kind = "cantrip" | "spell";
export type MysticDraft = Partial<Record<Kind, { from: PcSpellId; replacement?: Pick }>>;

/** Offered even when the number of spells doesn't change. Switch classes without
 * spending this choice or submitting an exchange on the other class’s level. */
export function mysticExchanges(
  before: PcBuild, entry: PcClass | undefined, draft: MysticDraft = {}, added: number[], update: (draft: MysticDraft) => void, disabled: boolean,
) {
  const own = entry && mysticList(before);
  const list = entry && classSpellList(before, entry);
  if (!entry || !own || !list || entry.id !== own.entry.id || entry.level !== own.entry.level + 1
    || entry.subclass?.catalogId !== own.entry.subclass?.catalogId) return;
  const ranks = Array.from({ length: classCasting(entry).maxSpellLevel }, (_, i) => i + 1);
  const available = new Set(own.active.map(spell => spell.id));
  const exclude = [...added, ...own.active.flatMap(spell => spell.spellId ?? [])];
  const requests: { from: PcSpellId; spellId: number }[] = [];
  const labels: string[] = [];
  const issues: string[] = [];
  const choices = (["cantrip", "spell"] as const).flatMap(kind => {
    const cantrip = kind === "cantrip";
    const held = own.active.filter(spell => (spell.level === 0) === cantrip && spell.spellId);
    if (!held.length) return [];
    const name = cantrip ? "cantrip" : "prepared spell";
    const selected = draft[kind];
    const replacement = selected?.replacement;
    if (selected) {
      if (!available.has(selected.from) || !replacement?.spellId || exclude.includes(replacement.spellId)) {
        issues.push(`Select another ${name} or keep your current one in Mystic Arts.`);
      } else {
        requests.push({ from: selected.from, spellId: replacement.spellId });
        labels.push(held.find(row => row.id === selected.from)?.name + " → " + replacement.label);
      }
    }
    return [(
      <div className={styles.choice} key={kind}>
        <label className={styles.choice}>Replace a {name}
          <select value={selected?.from ?? ""} disabled={disabled} onChange={event => {
            const from = held.find(spell => spell.id === event.target.value)?.id;
            update({ ...draft, [kind]: from ? { from } : undefined });
          }}>
            <option value="">Keep my {name}s</option>
            {held.map(spell => <option value={spell.id} key={spell.id}>{spell.name}</option>)}
          </select>
        </label>
        {selected && <SpellChooser named label={"New " + name} count={1} query={{ ...list, levels: cantrip ? [0] : ranks }}
          picks={replacement ? [replacement] : []} exclude={exclude} disabled={disabled}
          onChange={picks => update({ ...draft, [kind]: { ...selected, replacement: picks[0] } })} />}
      </div>
    )];
  });
  if (!choices.length) return;
  const decision: StopDecision = {
    key: "mysticChanges", label: "Mystic Arts", note: "Optional spell changes",
    state: issues.length ? "open" : "done", answer: issues.length ? "Choose a replacement" : labels.join(" · ") || "Keep current spells",
    workspace: <div className={styles.choice}>
      <p>On this Monk level, you can exchange one cantrip and one prepared spell for other Sorcerer spells.</p>
      {choices}
    </div>,
  };
  return { decision, requests, issues, labels };
}
