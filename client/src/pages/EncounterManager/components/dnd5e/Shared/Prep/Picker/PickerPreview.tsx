import { useState } from "react";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import { Glyph } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { ORIGIN_LABELS, originOf } from "src/pages/Compendium/components/provenance/OriginBadge.js";
import { useDebouncedValue } from "src/hooks/useDebouncedValue.js";
import { useDnD5eEntity } from "src/pages/EncounterManager/api/dnd5e/entities/query/useDnD5eEntityQueries.js";
import { TemplateReader } from "../../../LiveEncounter/CreatureReader/CreatureReader.js";
import { kindText, rating, sourceText } from "./browse.js";
import { standingText, type Standing } from "./reading.js";
import styles from "./Picker.module.css";

interface Props {
  template: EncounterPrepTemplate;
  place?: Standing;
  live: boolean;
  /** A request is out, and its picker stays until the answer. */
  busy: boolean;
  locate: (instanceId: number) => void;
}

/** The stat block of the row in focus. A character shows only what the list already knows: its sheet is never read. */
export function PickerPreview({ template, place, live, busy, locate }: Props) {
  // Holding an arrow key passes many rows. Only the one it stops on is read.
  const settled = useDebouncedValue(template.templateId, 120) === template.templateId;
  const [source, origin] = [sourceText(template), ORIGIN_LABELS[originOf(template)]];
  // Homebrew without a book of its own names both the same.
  if (template.role !== "pc") return <CreaturePreview key={template.templateId} settled={settled} template={template} source={source === origin ? origin : `${source} · ${origin}`} />;
  return <>
    <Heading template={template} detail={`${sourceText(template)} · PC · ${rating(template).replace("Lvl", "Level")}`} />
    {place ? <PlaceNote name={template.name} {...{ place, live, busy, locate }} /> : <>
      <p>{template.partyMember ? "Member of the campaign party. " : ""}Uses carried HP. Initiative is rolled at the table.</p>
      <p className={styles.muted}>Private sheet details stay closed in the picker.</p>
    </>}
  </>;
}

/** The way to a character that is already here, which neither moves nor copies it. */
export function PlaceNote({ name, place, live, busy, locate }: { name: string; place: Standing; live: boolean; busy: boolean; locate: (instanceId: number) => void }) {
  return <div className={styles.pcNote}>
    <strong>{name} is already {standingText[place.place]}</strong>
    <p>{place.place === "roster" ? "Open the existing character on the roster."
      : place.place === "reserve" ? `Use the existing entry to bring ${name} into ${live ? "combat" : "the opening roster"}.` : "Restore the existing character from the grave."}</p>
    <button type="button" className={styles.quiet} disabled={busy} onClick={() => locate(place.instanceId)}>
      {place.place === "roster" ? "Find on roster" : place.place === "reserve" ? "Find in Reserves" : "Find in Grave"}</button>
  </div>;
}

const Heading = ({ template, detail }: { template: EncounterPrepTemplate; detail: string }) => <div className={styles.id}>
  <span className={styles.glyph} aria-hidden="true"><Glyph iconKey={template.iconKey} /></span>
  <div><h2>{template.name}</h2><div className={styles.sourceLine}>{detail}</div></div>
</div>;

function CreaturePreview({ template, source, settled }: { template: EncounterPrepTemplate; source: string; settled: boolean }) {
  const { data, isError, refetch } = useDnD5eEntity(template.templateId, settled);
  const [retrying, setRetrying] = useState(false);
  if (data) return <TemplateReader entity={data} source={source} rating={data.printedDetails?.cr ? `CR ${data.printedDetails.cr}` : rating(template)} />;
  return <>
    <Heading template={template} detail={`${source} · ${kindText(template)} · ${rating(template)}`} />
    {isError && settled ? <p role="alert">The stat block could not be loaded. You can still pick it.{" "}
      <button type="button" className={styles.link} disabled={retrying} onClick={() => {
        setRetrying(true);
        void refetch().finally(() => setRetrying(false));
      }}>Try again</button></p>
      : <p className={styles.muted}>Loading the stat block…</p>}
  </>;
}
