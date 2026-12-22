import { useState } from "react";
import { catalogIcons } from "shared/domain/encounters/dnd5e/catalogIcons.js";
import { Glyph, iconCredit, iconName } from "./Glyph.js";
import styles from "./Art.module.css";

const suggestions = ["GiChest", "GiPerson", "GiTatteredBanner", "GiShieldEchoes"];
const normalize = (text: string) => text.toLowerCase().replace(/[\s:-]/g, "");
// Most sessions only render a handful of marks. Build the search index once, on first use.
let entries: { key: string; search: string }[] | undefined;
function iconMatches(query: string) {
  entries ??= Array.from(catalogIcons, key => ({ key, search: normalize(key + " " + iconName(key)) }));
  return entries.filter(entry => entry.search.includes(query)).map(entry => entry.key);
}

export function IconPicker({ value, onChange, compact, optional }: {
  value?: string; onChange: (key: string | null) => void; compact?: boolean;
  /** No value means no icon, not the plain token. */
  optional?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const query = normalize(search);
  const count = compact ? 10 : 24;
  const quick = compact && !query;
  const matches = quick ? [] : iconMatches(query);
  const keys = quick ? [...new Set([...suggestions, ...(value ? [value] : [])])] : matches.slice(page * count, (page + 1) * count);
  const credit = iconCredit(value);
  const button = (key?: string) => <button key={key ?? "token"} type="button" aria-pressed={value === key}
    aria-label={iconName(key)} title={compact ? iconName(key) : undefined} onClick={() => onChange(key ?? null)}>
    {compact ? <span aria-hidden="true"><Glyph iconKey={key} /></span> : <><span aria-hidden="true" className={styles.glyph}><Glyph iconKey={key} /></span>{iconName(key)}</>}
  </button>;
  return <div className={styles.picker}>
    {(value || !optional) && <div className={styles.current}>
      <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={value} /></span>
      <div>{iconName(value)}{credit && <div className={styles.credit}>
        {credit.includes("CC BY") ? <>
          {credit.split(", game-icons.net")[0]} · <a href="https://game-icons.net/" target="_blank" rel="noreferrer">game-icons.net</a>
          <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">CC BY 3.0</a>
        </> : credit}
      </div>}</div>
    </div>}
    <input type="search" aria-label="Search icons" placeholder="Search icons" value={search}
      onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={event => { setSearch(event.target.value); setPage(0); }} />
    <div role="group" aria-label={compact ? "Player icon" : "Catalog icon"} className={compact ? styles.choices : styles.choice}>
      {compact && button()}
      {keys.map(key => button(key))}
    </div>
    {!quick && (!matches.length ? <span role="status">No matching icons</span> :
      <div className={styles.pages}>
        <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
        {page + 1} / {Math.ceil(matches.length / count)}
        <button type="button" disabled={(page + 1) * count >= matches.length} onClick={() => setPage(page + 1)}>Next</button>
      </div>)}
  </div>;
}
