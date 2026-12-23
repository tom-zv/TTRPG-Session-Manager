import { useState } from "react";
import { FiBell } from "react-icons/fi";
import type { CompositionGroup, CompositionMember, StartingEffect } from "shared/DTO/encounterLibrary.js";
import type { EncounterPrepTemplate } from "shared/DTO/encounterPrep.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { rosterParts, type CompositionParts, type Omission, type OmissionAnswer, type OmissionAnswers, type RosterSelection } from "shared/domain/encounters/dnd5e/combat/composition.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import { iconName } from "src/pages/Compendium/components/entities/art/Glyph.js";
import { timeText } from "../../LiveEncounter/Console/scheduleText.js";
import { CreatureMark } from "../DnD5eEntityRow/CreatureMark.js";
import { shownScore } from "../turnText.js";
import styles from "./CompositionLibrary.module.css";

export const counted = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;

/** The GM's words for each member. Copies that read the same are told apart by their place in the entry. */
export function labelsOf(members: readonly CompositionMember[]): ReadonlyMap<string, string> {
  const name = (member: CompositionMember) => member.privateLabel || member.displayName || member.templateName;
  const totals = new Map<string, number>();
  for (const member of members) totals.set(name(member), (totals.get(name(member)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return new Map(members.map(member => {
    const text = name(member);
    const place = (seen.get(text) ?? 0) + 1;
    seen.set(text, place);
    return [member.key, totals.get(text)! > 1 ? `${text} · copy ${place}` : text];
  }));
}

/** This board's roster as an entry would hold it. */
export function boardParts(encounter: DnD5eEncounter, selection?: RosterSelection) {
  const entities = new Map(encounter.entities.map(entity => [entity.templateId, entity]));
  return rosterParts(rosterState({ ...encounter, entityStates: encounter.entities }), templateId => {
    const entity = entities.get(templateId);
    return entity && { templateName: entity.name, role: entity.role };
  }, selection ?? {
    keys: new Map(encounter.entities.flatMap(entity => entity.inGrave ? [] : [[entity.instanceId, "m" + entity.instanceId] as const])),
    includeInitiative: true, includeReminders: true,
  });
}

/** Combatants and turns, in the opening roster and in reserve. */
export function countEntry(members: readonly CompositionMember[]) {
  const count = (reserve: boolean) => {
    const here = members.filter(member => !!member.inReserve === reserve);
    const shared = new Set(here.flatMap(member => member.groupKey ?? []));
    return { members: here.length, turns: shared.size + here.filter(member => member.groupKey === undefined).length + here.filter(member => member.extraTurn).length };
  };
  return { opening: count(false), reserve: count(true) };
}

export function countText(members: readonly CompositionMember[]) {
  const { opening, reserve } = countEntry(members);
  return [opening.members && `${opening.members} opening`, reserve.members && `${reserve.members} in reserve`].filter(Boolean).join(" · ") || "Nobody";
}

/** `countText` as the object of a sentence: "1 combatant in the opening roster and 2 in reserve". */
export function rosterSentence(members: readonly CompositionMember[], setup: boolean) {
  const { opening, reserve } = countEntry(members);
  return [opening.members && `${counted(opening.members, "combatant")} in the ${setup ? "opening" : "active"} roster`,
    reserve.members && (opening.members ? `${reserve.members} in reserve` : `${counted(reserve.members, "combatant")} in reserve`)]
    .filter(Boolean).join(" and ") || "no combatants";
}

interface PreviewProps {
  parts: CompositionParts;
  templates?: readonly EncounterPrepTemplate[];
  effectName: (effect: StartingEffect) => string;
  labels?: ReadonlyMap<string, string>;
}

/** What an entry holds, or what a board holds once it is used. */
export function EntryPreview({ parts, templates, effectName, labels = labelsOf(parts.members) }: PreviewProps) {
  const { members, groups = [], effects = [], reminders = [] } = parts;
  const icons = new Map(templates?.map(template => [template.templateId, template.iconKey]));
  const { opening, reserve } = countEntry(members);
  const label = (key: string) => labels.get(key) ?? "a combatant who is not included";
  return <>
    {[{ title: "Opening", count: opening, inReserve: false }, { title: "In reserve", count: reserve, inReserve: true }].map(({ title, count, inReserve }) =>
      count.members > 0 && <section key={title} className={styles.rule} aria-label={title}>
        <h4 className={styles.section}>{title}<span>{counted(count.members, "combatant")} · {counted(count.turns, "turn")}</span></h4>
        {unitsOf(members.filter(member => !!member.inReserve === inReserve)).map(({ member, count: copies }) => {
          const group = groups.find(entry => entry.key === member.groupKey);
          const withPc = !!group && members.some(other => other.groupKey === group.key && other.role === "pc");
          return <div key={member.key} className={styles.unit}>
            <CreatureMark affiliation={member.role === "pc" ? "party" : member.affiliation ?? "enemy"} iconKey={icons.get(member.templateId)} />
            <div><strong>{unitName(member)}{copies > 1 && ` × ${copies}`}</strong><small>{notesOf(member, group)}</small></div>
            <span className={styles.score}>{scoreText(member, group, withPc)}</span>
          </div>;
        })}
      </section>)}
    {effects.length > 0 && <section className={styles.rule} aria-label="Starting effects">
      <h4 className={styles.section}>Starting effects<span>{effects.length}</span></h4>
      {effects.map((effect, index) => <p key={index} className={styles.line}><strong>{effectName(effect)}</strong>{" · "}
        {typeof effect.source === "object" ? `${label(effect.source.key)} → ` : effect.source === "environment" ? "Environment → " : ""}
        {effect.targets.map(target => label(target.key)).join(", ")}</p>)}
    </section>}
    {reminders.map((reminder, index) => <p key={index} className={styles.reminder}>
      <FiBell aria-hidden="true" />
      <span>GM reminder · {reminder.repeat && "From "}{timeText(reminder.round, reminder)} · {reminder.text}
        {reminder.link && <small>For {reminder.link.map(label).join(", ")}</small>}</span>
    </p>)}
  </>;
}

const unitName = (member: CompositionMember) => member.privateLabel || member.displayName || member.templateName;

/** Copies that are alike in everything the GM can see here stand on one row. */
function unitsOf(members: readonly CompositionMember[]) {
  const units = new Map<string, { member: CompositionMember; count: number }>();
  for (const member of members) {
    const alike = JSON.stringify(Object.entries({ ...member, key: undefined }).sort(([a], [b]) => a < b ? -1 : 1));
    const unit = units.get(alike);
    if (unit) unit.count++;
    else units.set(alike, { member, count: 1 });
  }
  // The party stands first, as on the roster.
  return [...units.values()].sort((a, b) => Number(b.member.role === "pc") - Number(a.member.role === "pc"));
}

function notesOf(member: CompositionMember, group?: CompositionGroup) {
  const name = unitName(member);
  return [
    member.role === "pc" && "Party PC · Current HP",
    name !== member.templateName && member.templateName,
    member.privateLabel && member.displayName && `Players see ${member.displayName}`,
    member.extraTurn && "Two turns · One combatant",
    member.hidden && "Hidden",
    group && `Shared turn${group.name === name ? "" : ` · ${group.name}`}`,
    member.icon ? `Disguised as ${iconName(member.icon)}` : member.disguised && "Disguised",
    member.hp === "roll" ? "Rolled HP" : typeof member.hp === "number" && `${member.hp} HP`,
  ].filter(Boolean).join(" · ") || "One turn";
}

function scoreText(member: CompositionMember, group: CompositionGroup | undefined, withPc: boolean) {
  if (withPc || (member.role === "pc" && member.initiative === undefined)) return "Roll at table";
  const text = (total: CompositionMember["initiative"]) => total === "roll" ? "Roll" : shownScore(total ?? null);
  return "Init. " + [text(group ? group.initiative : member.initiative), ...(member.extraTurn ? [text(member.extraTurn.initiative)] : [])].join(" / ");
}

/** Answers to what leaving members out touches. One holds only for the question it was given to. */
export function useOmissionAnswers(omissions: readonly Omission[]) {
  const [given, setGiven] = useState<Readonly<Record<string, OmissionAnswer>>>({});
  const asked = new Map(omissions.map(omission => [omission.id, JSON.stringify(omission)]));
  const answers: OmissionAnswers = Object.fromEntries([...asked].flatMap(([id, question]) => question in given ? [[id, given[question]]] : []));
  return { answers, answer: (id: string, choice: OmissionAnswer | undefined) => {
    const question = asked.get(id);
    if (question === undefined) return;
    const { [question]: before, ...rest } = given;
    void before;
    setGiven(choice === undefined ? rest : { ...rest, [question]: choice });
  } };
}

/** Everything that names someone who is left out, each with its own answer. Nothing is chosen for the GM. */
export function OmissionReview({ omissions, answers, answer, label, members, effectName }: {
  omissions: readonly Omission[];
  answers: OmissionAnswers;
  answer: (id: string, choice: OmissionAnswer | undefined) => void;
  label: (key: string) => string;
  members: readonly CompositionMember[];
  effectName: (effect: StartingEffect) => string;
}) {
  if (!omissions.length) return null;
  const open = omissions.filter(({ id }) => answers[id] === undefined).length;
  const isPc = (key: string) => members.some(member => member.key === key && member.role === "pc");
  return <section className={styles.review} aria-label="Who is left out">
    <strong>{open ? `Choose what happens to ${counted(open, "connection")}` : "Everything left out is answered"}</strong>
    {omissions.map(omission => {
      const { id, leaving, staying } = omission;
      const value = answers[id];
      // Nobody rolls for a player character.
      const rollers = omission.kind === "turn" ? staying.filter(key => omission.group.initiative !== "roll" || !isPc(key)) : [];
      const options: { value: string; label: string; answer: OmissionAnswer }[] = omission.kind === "turn" ? [
        ...rollers.map(rollerKey => ({ value: "roller:" + rollerKey, label: staying.length > 1 ? `Keep it shared · ${label(rollerKey)} rolls` : `Keep the turn for ${label(rollerKey)}`, answer: { rollerKey } })),
        ...(staying.length > 1 || !rollers.length ? [{ value: "apart", label: "Each takes a turn of their own", answer: "apart" as const }] : []),
      ] : [
        ...(omission.kind === "reminder" ? [{ value: "keep", label: staying.length ? `Keep it for ${staying.map(label).join(", ")}` : "Keep it without the link", answer: "keep" as const }]
          : staying.length ? [{ value: "keep", label: omission.sourceLeft ? "Keep it without a source" : "Keep it on those who stay", answer: "keep" as const }] : []),
        { value: "drop", label: "Leave it out too", answer: "drop" as const },
      ];
      const what = omission.kind === "turn" ? `Shared turn “${omission.group.name}”`
        : omission.kind === "effect" ? `Starting effect “${effectName(omission.effect)}”` : `Reminder “${omission.reminder.text}”`;
      const lost = omission.kind === "turn" && leaving.includes(omission.group.rollerKey) ? `${label(omission.group.rollerKey)} rolls for it. `
        : omission.kind === "effect" && omission.sourceLeft && typeof omission.effect.source === "object" ? `It comes from ${label(omission.effect.source.key)}. ` : "";
      return <label key={id} className={styles.question}>
        <span>{what}<small>{lost}Left out: {leaving.map(label).join(", ")}</small></span>
        <select value={value === undefined ? "" : typeof value === "object" ? "roller:" + value.rollerKey : value}
          onChange={event => answer(id, options.find(option => option.value === event.target.value)?.answer)}>
          <option value="">Choose…</option>
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>;
    })}
  </section>;
}
