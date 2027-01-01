import { useId, type ReactNode } from "react";
import { FiChevronDown } from "react-icons/fi";
import type { PcCatalogLinkedOption, PcCatalogOptionDetail, PcCatalogOptionIdentity } from "shared/DTO/pcCatalog/types.js";
import { termsOfUse } from "shared/domain/dnd5e/featureUse.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { pcSectionText } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { Button } from "src/components/Button/Button.js";
import { useReaderPart } from "../../../hooks/useReaderMemory.js";
import type { PcCatalogAdapter, PcCatalogLoad } from "../../pcSheet/catalogAdapter.js";
import { CATALOG_KIND_LABELS } from "../../pcSheet/features/buildChanges.js";
import { familyName } from "../../pcSheet/features/familyNames.js";
import { ProvenanceNote } from "../../provenance/ProvenanceNote.js";
import { LinkedText } from "../../RichText/LinkedText.js";
import { SpellLink } from "../../spells/SpellLink.js";
import { UseRulesLines } from "../../useRules/UseRulesLines.js";
import { LevelTable } from "./LevelTable.js";
import { keyFacts } from "./optionFacts.js";
import { mayHaveSpellList, optionPage, ownFeature, type LevelGroup, type PageBlock, type PageLine } from "./optionPageModel.js";
import { OptionName } from "./OptionName.js";
import { answerText } from "../answerText.js";
import styles from "./OptionReader.module.css";

type Reader = { detail: PcCatalogOptionDetail; catalog: PcCatalogAdapter };

/** An option's page in the Compendium, in the order its book prints it. Pickers and choosers show `OptionPreview`. */
export function OptionReader({ detail, catalog }: Reader) {
  const headingId = useId();
  const introduction = ownFeature(detail);
  // Read like any detail: refused (hidden or removed since), its text and its place are left out.
  const own = catalog.useDetail(introduction?.option.id ?? null);
  const ownDetail = introduction && own.status === "ready" ? own.data : undefined;
  const page = optionPage(detail, ownDetail);
  // A class has them among its traits, and a subclass's level already stands under its name.
  const facts = detail.kind === "class" ? [] : keyFacts(detail).filter(fact => !(fact.label === "Subclass" && detail.level === detail.metadata.subclassEntryLevel));
  const repeats = detail.metadata.repeatable && !detail.sections.some(({ title, text }) => /^\W*repeatable\b/im.test(title ?? "") || /^\W*repeatable\b/im.test(text));
  return (
    <article className={styles.page} aria-labelledby={headingId}>
      <header className={styles.header}>
        <h2 id={headingId} className={styles.name}>{detail.name}</h2>
        <p className={styles.meta}><Meta detail={detail} /></p>
        {detail.prerequisiteText && <p className={styles.meta}>Prerequisite: <LinkedText text={detail.prerequisiteText} /></p>}
        {repeats && <p className={styles.meta}>Repeatable</p>}
      </header>
      {(facts.length > 0 || page.creatureType) && (
        <dl className={styles.facts} aria-label="Key facts">
          {page.creatureType && <div className={styles.fact}><dt>Creature Type</dt><dd><LinkedText text={page.creatureType} /></dd></div>}
          {facts.map(fact => <div key={fact.label} className={styles.fact}><dt>{fact.label}</dt><dd className={styles.value}>{fact.value}</dd></div>)}
        </dl>
      )}
      <Blocks blocks={page.blocks} />
      {page.traits && (page.traits.rows.length > 0 || page.traits.equipment.length > 0) && (
        <Part title="Core traits">
          <dl className={styles.rows}>
            {page.traits.rows.map(line => <Row key={line.key} label={line.label}>{line.text}</Row>)}
            {page.traits.equipment.length > 0 && <Row label="Starting equipment"><Lines lines={page.traits.equipment} /></Row>}
          </dl>
        </Part>
      )}
      {page.multiclass && (
        <Part title="As a multiclass character">
          <dl className={styles.rows}>{page.multiclass.map(line => <Row key={line.key} label={line.label}>{line.text}</Row>)}</dl>
        </Part>
      )}
      {introduction && own.status === "loading" && <p className={styles.meta} role="status">Loading the introduction…</p>}
      {introduction && ownDetail && (
        <Part title={introduction.level === undefined ? "Introduction" : `Level ${introduction.level}`} mark={<OptionName option={introduction.option} />}>
          <Blocks blocks={ownDetail.sections.map(section => ({ type: "text", section }))} />
        </Part>
      )}
      {page.table && <Part title={detail.kind === "class" ? "Level table" : "Values by level"}><LevelTable name={detail.name} table={page.table} /></Part>}
      {page.levels.length > 0 && <Part title="Features by level"><Levels levels={page.levels} /></Part>}
      {detail.kind === "class" && <Children catalog={catalog} parent={detail} kind="subclass" title="Subclasses" />}
      {(detail.kind === "species" || detail.kind === "lineage") && <Children catalog={catalog} parent={detail} kind="lineage" title="Lineages" named={page.lineages} />}
      {mayHaveSpellList(detail) && <SpellList key={detail.id} catalog={catalog} id={detail.id} />}
      {detail.metadata.uses?.map(use => (
        <Part key={use.key} title={use.name} mark={<span className={styles.meta}>{["Use in a fight", use.branch && `Only with ${answerText(use, detail.metadata)}`, use.timing, ...termsOfUse(use)].filter(Boolean).join(" · ")}</span>}>
          <UseRulesLines rules={use} owner="feature" className={[detail, detail.parent].find(option => option?.kind === "class")?.name} />
        </Part>
      ))}
      {page.choices.length > 0 && (
        <Part title="Choices"><ul className={styles.list}>{page.choices.map(line => <li key={line.key}><Line line={line} /></li>)}</ul></Part>
      )}
      {page.seeAlso.length > 0 && (
        <Part title="See also">
          <ul className={styles.names}>
            {page.seeAlso.map(({ option, level }) => (
              <li key={option.id}><OptionName option={option} /> <span className={styles.meta}>{[CATALOG_KIND_LABELS[option.kind], level !== undefined && `Level ${level}`].filter(Boolean).join(" · ")}</span></li>
            ))}
          </ul>
        </Part>
      )}
      <ProvenanceNote origin={detail.origin} source={detail.source} />
    </article>
  );
}

/** Kind or category, owner, level, book and page. */
function Meta({ detail }: { detail: PcCatalogOptionDetail }) {
  const { kind, families, parent, level, source, edition, page } = detail;
  const parts: { key: string; content: ReactNode }[] = [
    { key: "kind", content: kind === "feat" && families?.length ? families.map(code => familyName(code)).join(", ") : CATALOG_KIND_LABELS[kind] },
    ...(kind === "optionalFeature" && families?.length ? [{ key: "family", content: families.map(code => familyName(code)).join(", ") }] : []),
    ...(parent ? [{ key: "parent", content: <OptionName option={parent} /> }] : []),
    ...(level !== undefined ? [{ key: "level", content: `Level ${level}` }] : []),
    { key: "source", content: source },
    ...(edition ? [{ key: "edition", content: edition }] : []),
  ];
  return <>{parts.map(({ key, content }, index) => <span key={key}>{index > 0 && " · "}{content}</span>)}{page !== undefined && `, page ${page}`}</>;
}

function Part({ title, mark, children }: { title: string; mark?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.part} aria-labelledby={id}>
      <h3 className={styles.heading}><span id={id}>{title}</span>{mark && <span className={styles.mark}>{mark}</span>}</h3>
      {children}
    </section>
  );
}

function Row({ label, children }: { label?: string; children: ReactNode }) {
  return <div className={styles.row}><dt>{label}</dt><dd>{children}</dd></div>;
}

const Lines = ({ lines }: { lines: readonly string[] }) => (
  <>{lines.map((line, index) => <span key={index} className={styles.line}><LinkedText text={line} /></span>)}</>
);

function Line({ line: { label, text } }: { line: PageLine }) {
  return <><strong>{text === undefined ? label : `${label}:`}</strong>{text !== undefined && <> <LinkedText text={text} /></>}</>;
}

function Blocks({ blocks }: { blocks: readonly PageBlock[] }) {
  if (blocks.length === 0) return null;
  return (
    <div className={styles.text}>
      {blocks.map((block, index) => block.type === "text"
        ? <LinkedText key={index} block text={pcSectionText(block.section, true)} />
        : (
          <dl key={index} className={styles.rows}>
            {block.rows.map((row, at) => <Row key={at} label={row.label}>{row.option ? <OptionName option={row.option}>{row.lines.map(stripInlineTags).join(" ")}</OptionName> : <Lines lines={row.lines} />}</Row>)}
          </dl>
        ))}
    </div>
  );
}

function Levels({ levels }: { levels: readonly LevelGroup[] }) {
  return (
    <dl className={styles.rows}>
      {levels.map(({ level, features, choices }) => (
        <Row key={level} label={`Level ${level}`}>
          <ul className={styles.list}>
            {features.map(({ option, later }) => (
              <li key={option.id}>
                <OptionName option={option} />
                {later.length > 0 && <span className={styles.meta}> · also level{later.length > 1 ? "s" : ""} {later.join(", ")}</span>}
              </li>
            ))}
            {choices.map(line => <li key={line.key}><Line line={line} /></li>)}
          </ul>
        </Row>
      ))}
    </dl>
  );
}

function ReadStatus({ load, loading }: { load: PcCatalogLoad<unknown>; loading: string }) {
  if (load.status === "loading") return <p className={styles.meta} role="status">{loading}</p>;
  if (load.status !== "error") return null;
  return <div role="alert"><p className={styles.meta}>{load.error}</p><Button size="sm" onClick={load.retry}>Retry</Button></div>;
}

/** The most one read of the catalog returns. */
const CHILD_PAGE = 100;

/** The subclasses or lineages of an option that this viewer can see. */
function Children({ catalog, parent, kind, title, named = [] }: {
  catalog: PcCatalogAdapter; parent: PcCatalogOptionDetail; kind: "subclass" | "lineage"; title: string;
  /** Options the page's own links name; one can stand under another parent. */
  named?: readonly PcCatalogLinkedOption[];
}) {
  const load = catalog.useSearch({ parentId: parent.id, kind, limit: CHILD_PAGE });
  const rows = load.data?.rows ?? [];
  const options: PcCatalogOptionIdentity[] = [...rows, ...named.filter(option => !rows.some(row => row.id === option.id))];
  if (options.length === 0 && load.status === "ready") return null;
  const more = (load.data?.total ?? 0) - rows.length;
  return (
    <Part title={title}>
      {options.length > 0 && (
        <ul className={styles.names}>
          {options.map(option => <li key={option.id}><OptionName option={option} /> <span className={styles.meta}>{option.source}</span></li>)}
        </ul>
      )}
      <ReadStatus load={load} loading={`Loading ${title.toLowerCase()}…`} />
      {more > 0 && <p className={styles.meta}>And {more} more in the options list.</p>}
    </Part>
  );
}

/** The spells on the option's own list that this viewer can see. Reads nothing until it is opened. */
function SpellList({ catalog, id }: { catalog: PcCatalogAdapter; id: number }) {
  const [open, setOpen] = useReaderPart("spell list");
  const panelId = useId();
  const load = catalog.useSpellSearch({ listOptionId: id, q: "", limit: Number.POSITIVE_INFINITY }, { enabled: open });
  const levels = [...Map.groupBy(load.data ?? [], spell => spell.level)].sort(([a], [b]) => a - b);
  return (
    <section className={styles.part} aria-label="Spell list">
      <h3 className={styles.heading}>
        <button type="button" className={styles.toggle} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          Spell list<FiChevronDown aria-hidden="true" />
        </button>
      </h3>
      <div id={panelId} hidden={!open}>
        {open && <ReadStatus load={load} loading="Loading spells…" />}
        {open && load.status === "ready" && (levels.length === 0
          ? <p className={styles.meta}>No spells on this list.</p>
          : (
            <dl className={styles.rows}>
              {levels.map(([level, spells]) => (
                <Row key={level} label={level === 0 ? "Cantrips" : `Level ${level}`}>
                  <ul className={styles.spells}>
                    {spells.map(spell => <li key={spell.id}><SpellLink name={spell.name} source={spell.source} spellId={spell.id} /></li>)}
                  </ul>
                </Row>
              ))}
            </dl>
          ))}
      </div>
    </section>
  );
}
