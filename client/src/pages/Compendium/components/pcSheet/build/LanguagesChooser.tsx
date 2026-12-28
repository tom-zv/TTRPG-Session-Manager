import { useId, useState } from "react";
import type { PcBuild, PcLanguageTable } from "shared/DTO/pcSheets/types.js";
import { azerothLanguages, fixedLanguage, languageIdentity, languageRolls, STANDARD_LANGUAGES, type PcLanguageDie } from "shared/domain/encounters/dnd5e/pcLanguages.js";
import { Button } from "src/components/Button/Button.js";
import { ChipChooser, type Chip } from "../features/choosers/ChipChooser.js";
import styles from "./OriginStop.module.css";

const labels = { standard: "Standard", alliance: "Alliance", horde: "Horde", unaffiliated: "Unaffiliated" };
const tables: PcLanguageTable[] = ["standard", "alliance", "horde", "unaffiliated"];
const has = (list: readonly string[], name: string) => list.some(entry => languageIdentity(entry) === languageIdentity(name));
const available = (table: PcLanguageTable, rules: "2024" | "2014") => table === "standard" ? STANDARD_LANGUAGES[rules] : azerothLanguages[table];

type Selection = PcBuild["originLanguages"];

/** A character can already know languages from outside Origin, including a class language and typed ones. */
export function languagesAnswer(own: readonly string[], given: readonly string[], rules: "2024" | "2014", selection: Selection) {
  const table = selection?.table ?? "standard";
  const fixed = fixedLanguage[table];
  const known = [...fixed ? [fixed] : [], ...given];
  const legacy = table === "standard" && rules === "2014";
  const count = table === "unaffiliated" ? 3 : 2;
  const shown = [...own, ...given.filter(name => !has(own, name))];
  const picks = own.filter(name => !has(known, name) &&
    (table === "standard" || (has(selection?.learned ?? [], name) && has(available(table, rules), name))));
  return { table, picks, shown, count, legacy, done: legacy ? shown.length > 0 : picks.length >= count };
}

type LanguagesChooserProps = {
  own: readonly string[];
  given: readonly string[];
  /** An older character may not record which languages came from Origin. */
  earlier?: readonly string[];
  rules: "2024" | "2014";
  selection: Selection;
  onChange: (list: string[], table: PcLanguageTable) => void;
  rollDie?: (faces: number) => number;
  disabled?: boolean;
};

export function LanguagesChooser({ own, given, earlier, rules, selection, onChange, rollDie, disabled }: LanguagesChooserProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [result, setResult] = useState("");
  const { table, picks, legacy, count } = languagesAnswer(own, given, rules, selection);
  const fixed = fixedLanguage[table];
  const known = [...fixed ? [fixed] : [], ...given, ...own.filter(name => !has(picks, name))];
  const retained = earlier?.filter(name => has(own, name) && !has(given, name) && !(fixed && has([fixed], name)));
  const names = available(table, rules);
  const chips: Chip[] = [...names, ...picks.filter(name => !has(names, name))].map(name => ({
    pick: { key: name.toLowerCase(), label: name },
    ...(has(known, name) ? { held: "Known" } : {}),
  }));
  const save = (next: readonly string[]) => {
    const held = own.filter(name => !has(picks, name));
    onChange([...held, ...next.filter(name => !has(known, name))], table);
  };
  const changeTable = (next: PcLanguageTable) => {
    if (next === table) return;
    const nextFixed = fixedLanguage[next];
    const learned = selection?.learned ?? [];
    const other = own.filter(name => !has(learned, name) || has(given, name));
    const kept = picks.filter(name => has(learned, name) && has(available(next, rules), name) && name !== nextFixed);
    const required = nextFixed && !has(other, nextFixed) ? [nextFixed] : [];
    onChange([...required, ...other, ...kept.slice(0, next === "unaffiliated" ? 3 : 2)], next);
    setResult("");
  };
  const add = () => {
    const name = text.trim();
    if (!name || has(known, name) || has(picks, name)) return;
    save([...picks, name]);
    setText("");
  };
  const roll = (die: PcLanguageDie) => {
    const face = rollDie?.(12) ?? 1 + Math.floor(Math.random() * 12);
    const name = languageRolls[die][face - 1];
    const duplicate = has(known, name) || has(picks, name);
    setResult(`${labels[die]} d12 · ${face} · ${name}${duplicate ? " already known. Roll again." : ""}`);
    if (!duplicate) save([...picks, name]);
  };
  const full = !legacy && picks.length >= count;
  const dice: PcLanguageDie[] = table === "unaffiliated" ? ["alliance", "horde"] : [table];
  return (
    <div className={styles.languages}>
      <div className={styles.inlineGroup}>
        <label className={styles.subLabel} htmlFor={id + "-table"}>Language table</label>
        <select className={styles.text} id={id + "-table"} value={table} disabled={disabled} onChange={event => {
          const next = tables.find(key => key === event.target.value);
          if (next) changeTable(next);
        }}>
          <option value="standard">Standard</option>
          <optgroup label="World of Warcraft">
            <option value="alliance">Alliance</option>
            <option value="horde">Horde</option>
            <option value="unaffiliated">Unaffiliated</option>
          </optgroup>
        </select>
      </div>
      {table !== "standard" && <p className={styles.muted}>{fixed ? `${fixed} plus two ${labels[table]} languages.` :
        "Choose three from either table. Common or Orcish is recommended."} Only Origin picks change when switching tables.</p>}
      {table !== "standard" && !!retained?.length && <p className={styles.muted}>
        Your earlier languages stay ({retained.join(", ")}). Remove any you no longer need under Details → Proficiencies and languages.
      </p>}
      <ChipChooser
        label={legacy ? "Languages" : labels[table] + " languages"}
        count={legacy ? chips.length : Math.max(count, picks.length)}
        picks={picks.map(name => ({ key: name.toLowerCase(), label: name }))}
        chips={chips}
        disabled={disabled}
        noun="languages"
        onChange={next => { setResult(""); save(next.map(pick => pick.label)); }}
      />
      {!legacy && <div className={styles.inlineGroup}>
        {dice.map(die => <Button key={die} size="sm" variant="secondary" disabled={disabled || full} onClick={() => roll(die)}>
          {dice.length === 1 ? "Roll d12" : `Roll ${labels[die]} d12`}
        </Button>)}
        <span className={styles.muted} role="status">{result}</span>
      </div>}
      {table === "standard" && <div className={styles.inlineGroup}>
        <label htmlFor={id} className={styles.subLabel}>Not listed</label>
        <input id={id} className={styles.text} placeholder="Type a language" value={text} disabled={disabled || full}
          onChange={event => setText(event.target.value)} onKeyDown={event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add();
          }} />
        <Button size="sm" variant="secondary" disabled={disabled || !text.trim() || full} onClick={add}>Add</Button>
      </div>}
    </div>
  );
}
