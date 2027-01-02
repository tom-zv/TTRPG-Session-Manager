import { useId, useState } from "react";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcAcquireLine, PcBuild, PcCalculatedAttack, PcCalculatedModifier, PcFeatureId, PcOrigin, PcOriginRef, PcSheet } from "shared/DTO/pcSheets/types.js";
import { stripInlineTags } from "shared/domain/dnd5e/richText.js";
import { parsePcOriginRef, pcBuildOrigins } from "shared/domain/encounters/dnd5e/pcAcquire/origins.js";
import { pcPicksNowGranted } from "shared/domain/encounters/dnd5e/pcAcquire/grants.js";
import { PC_REPLACED_FIELD, pcLineageChain, pcSelectedLineages, pcSpeciesLineageIds, replacedMark } from "shared/domain/encounters/dnd5e/pcAcquire/lineage.js";
import { pcCounterName, pcLostBenefits, pcLostCounters } from "shared/domain/encounters/dnd5e/pcAcquire/lineageLosses.js";
import { pcObsoleteGrantMarks } from "shared/domain/encounters/dnd5e/pcAcquire/marks.js";
import { pcSettledOriginTexts } from "shared/domain/encounters/dnd5e/pcAcquire/originText.js";
import { pcUnlistedSpells, refreshPcOrigin } from "shared/domain/encounters/dnd5e/pcAcquire/refresh.js";
import { isPcMissingLine, pcReviewLines, pcReviewOptionIds, pcUntickedLines } from "shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js";
import { classCasting } from "shared/domain/encounters/dnd5e/pcClassRules.js";
import { calculatePcSheetPreview } from "shared/domain/encounters/dnd5e/pcResources.js";
import { pcPsionicKeptSpell } from "shared/domain/encounters/dnd5e/pcPsionicSorcery.js";
import { pcJackOfAllTrades } from "shared/domain/encounters/dnd5e/pcSheet.js";
import { Button } from "src/components/Button/Button.js";
import { canRun, usePcSheetAdapter } from "../adapter.js";
import { usePcCatalogAdapter, type PcCatalogAdapter, type PcCatalogDetails } from "../catalogAdapter.js";
import { CommandNote } from "../CommandNote.js";
import { ABILITY_NAMES, ABILITY_ORDER, formatModifier, SKILL_ORDER, skillName } from "../play/AbilitiesAndSkills.js";
import { FeatureParagraph } from "../play/FeaturePreview.js";
import { recoveryLabel } from "../play/PlayTab.js";
import { useCommand } from "../useCommand.js";
import { useSheetReread } from "../useSheetReread.js";
import { keepRules, lostRules, NO_ANSWERS, updateAdditions, updateCommandLines, type LostRule } from "./acquireDraft.js";
import { castingText, scalingText } from "./rulesText.js";
import { useAcquirePreview } from "./useAcquirePreview.js";
import styles from "./CatalogDriftNotice.module.css";

/** Origins a player reviews: a pool or spell source follows the option that brought it. */
const REVIEWED = new Set(["class", "subclass", "species", "background", "feature"]);

type Drift = { ref: PcOriginRef; origin: PcOrigin; state: "changed" | "removed" };

export function driftedOrigins(sheet: PcSheet): Drift[] {
  const states = sheet.catalogStates ?? {};
  return pcBuildOrigins(sheet.build).flatMap(({ ref, origin }) => {
    const state = states[ref];
    return (state === "changed" || state === "removed") && REVIEWED.has(parsePcOriginRef(ref).kind) ? [{ ref, origin, state }] : [];
  });
}

/**
 * Notices for held origins the Compendium changed or removed since they were acquired (design §2 step 8,
 * §6 "Drift"). The sheet keeps its copy until the player reviews an update; a removed option has nothing to
 * update to. The review shows the differences worked out locally; `refreshOrigin` itself is never predicted.
 */
export function CatalogDriftNotice() {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  // Catalog edits made elsewhere send the sheet no signal: read it again when the notices are shown
  // and when the page is looked at again, so a change since the sheet was read appears.
  useSheetReread(pcBuildOrigins(sheet.build).some(({ origin }) => origin.catalogId !== undefined));
  // A review stays open after its update succeeds, when the origin no longer drifts, to show what it dropped.
  const [held, setHeld] = useState<Partial<Record<PcOriginRef, Drift>>>({});
  const drifts = driftedOrigins(sheet);
  const settled = Object.values(held).flatMap(drift => drift && !drifts.some(entry => entry.ref === drift.ref) ? [drift] : []);
  const changed = [...drifts.filter(drift => drift.state === "changed"), ...settled];
  const removed = drifts.filter(drift => drift.state === "removed");
  if (changed.length === 0 && removed.length === 0) return null;
  const hold = (drift: Drift, on: boolean) => setHeld(current => {
    const next = { ...current };
    if (on) next[drift.ref] = drift;
    else delete next[drift.ref];
    return next;
  });
  return (
    <section className={styles.notices} aria-label="Compendium changes">
      {changed.map(drift => (
        <DriftRow key={drift.ref} drift={drift} catalog={catalog} settled={settled.includes(drift)} onHold={on => hold(drift, on)} />
      ))}
      {removed.length > 0 && (
        <div className={styles.notice} data-state="removed">
          <p className={styles.message}>
            {removed.length === 1
              ? <><strong>{removed[0].origin.name}</strong> was removed from the Compendium. {sheet.entity.name} keeps its copy.</>
              : <>Removed from the Compendium: {removed.map((drift, index) => (
                <span key={drift.ref}>{index > 0 && ", "}<strong>{drift.origin.name}</strong></span>
              ))}. {sheet.entity.name} keeps their copies.</>}
          </p>
        </div>
      )}
    </section>
  );
}

function DriftRow({ drift, catalog, settled, onHold }: {
  drift: Drift; catalog: PcCatalogAdapter | null; settled: boolean; onHold: (on: boolean) => void;
}) {
  const { sheet, context } = usePcSheetAdapter();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const canRefresh = catalog !== null && canRun(context, "refreshOrigin");
  const close = () => {
    setOpen(false);
    onHold(false);
  };
  return (
    <div className={styles.notice} data-state={drift.state}>
      {!settled && (
        <p className={styles.message}>
          <strong>{drift.origin.name}</strong> changed in the Compendium. {sheet.entity.name} keeps the earlier version until you update it.
        </p>
      )}
      {canRefresh && !settled && (
        <Button size="sm" variant="secondary" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => (open ? close() : setOpen(true))}>
          {open ? "Close review" : "Review update"}
        </Button>
      )}
      {(open || settled) && catalog && <DriftReview id={panelId} drift={drift} catalog={catalog} onHold={() => onHold(true)} onClose={close} />}
    </div>
  );
}

/** `long`: whole texts, shown on request rather than inline. */
type Difference = { label: string } & ({ before: string; after: string } | { before: string[]; after: string[] });

const JACK_TEXT = { skills: "on skills", skillsAndInitiative: "on skills and initiative" } as const;

/** "+7, 1d8+4 thunder", or "DC 14, 2d10 acid". */
const lineText = ({ roll, rollValue, damageValues }: PcCalculatedAttack) => [
  typeof rollValue === "number" ? roll.kind === "save" ? `DC ${rollValue}` : formatModifier(rollValue) : rollValue,
  ...damageValues.map(damage => `${damage.expression} ${damage.type}`),
].filter(Boolean).join(", ");

/**
 * The read-only attack lines owners give (natural attacks, the weapons of worn armor) by name, which a changed rule keeps
 * where its ID is new. Two lines of one name read together.
 */
function ownerAttacks(attacks: readonly PcCalculatedAttack[]): Map<string, string> {
  const lines = new Map<string, string>();
  for (const attack of attacks.filter(({ id }) => id.startsWith("unarmed:"))) {
    const held = lines.get(attack.name);
    lines.set(attack.name, held ? `${held} · ${lineText(attack)}` : lineText(attack));
  }
  return lines;
}

/**
 * What the server took besides what the review showed (`expected`, the sheet as the review worked it out) and what its reply
 * names. A dropped answer names its picks ("… was removed: Dwarvish, Elvish."), so the training of one is not said twice.
 */
function goneUnsaid(before: PcSheet, expected: PcBuild, after: PcSheet, messages: readonly string[], psionicSorcery?: boolean): string[] {
  const plain = (name: string) => name.replace(/ (?:language|expertise|proficiency(?: and expertise)?|[+−-]\d+)$/, "").trim().toLowerCase();
  const shown = new Set(pcLostBenefits(before, { build: expected, entity: before.entity }));
  const said = new Set(messages.flatMap(message => [message, ...message.replace(/\.$/, "").split(": ").at(-1)!.split(", ")]).map(plain));
  return pcLostBenefits(before, after).filter(name => !shown.has(name) && !said.has(plain(name))
    && !(psionicSorcery && pcPsionicKeptSpell(after.calculated.spells, { name })));
}

function differences(sheet: PcSheet, after: PcBuild, ref: PcOriginRef, option?: PcCatalogOptionDetail): Difference[] {
  const before = sheet.build;
  const changes: Difference[] = [];
  const add = (label: string, was: string | undefined, now: string | undefined) => {
    if ((was ?? "") !== (now ?? "")) changes.push({ label, before: was || "none", after: now || "none" });
  };
  const { kind, id } = parsePcOriginRef(ref);
  const origin = (build: PcBuild) => pcBuildOrigins(build).find(entry => entry.ref === ref)?.origin;
  add("Name", origin(before)?.name, origin(after)?.name);
  if (kind === "class" || kind === "subclass") {
    const was = before.classes.find(entry => entry.id === id);
    const now = after.classes.find(entry => entry.id === id);
    if (was && now) {
      add("Hit Die", `d${was.hitDie}`, `d${now.hitDie}`);
      const casting = (entry: typeof was) => entry.rules
        ? castingText(kind === "class" ? entry.rules.spellcasting : entry.rules.subclassSpellcasting)
        : classCasting(entry).maxSpellLevel >= 0 ? "Spellcasting override" : "No spellcasting";
      add("Spellcasting", casting(was), casting(now));
    }
  }
  if (kind === "feature" || kind === "species" || kind === "background") {
    const text = (build: PcBuild) => {
      const feature = build.features.find(entry => kind === "feature" ? entry.id === id : entry.source.catalogId !== undefined && entry.source.catalogId === build[kind]?.catalogId);
      return (feature?.sourceParagraphs ?? feature?.paragraphs) ?? [];
    };
    const was = text(before);
    const now = text(after);
    // Shown without links, so a text that only gained some reads the same.
    if (stripInlineTags(was.join("\n")) !== stripInlineTags(now.join("\n"))) changes.push({ label: "Rules text", before: was, after: now });
  }
  // A free cast's counter is labelled with its option, which can have several: the spell says which one (C14-2-R9).
  const counter = (pool: PcBuild["pools"][number]) => pcCounterName(after, pool);
  // The counters whose stored uses or recovery the update changes. What a rule changes on the others is named below.
  const named = { uses: new Set<string>(), recovery: new Set<string>() };
  for (const pool of after.pools) {
    const was = before.pools.find(entry => entry.id === pool.id);
    if (!was || was === pool) continue;
    const limit = (entry: typeof pool) => entry.scaling ? scalingText(entry.scaling, after.classes) : `${entry.capacity}`;
    add(`${counter(pool)} uses`, limit(was), limit(pool));
    if (limit(was) !== limit(pool)) named.uses.add(pool.id);
    if (JSON.stringify(was.recovery) !== JSON.stringify(pool.recovery)) {
      changes.push({ label: `${counter(pool)} recovery`, before: "yours", after: "the Compendium's" });
      named.recovery.add(pool.id);
    }
  }
  for (const source of after.spellSources) {
    const was = before.spellSources.find(entry => entry.id === source.id);
    if (was && was !== source) add(`${source.origin.name} spell ability`, was.ability?.toUpperCase(), source.ability?.toUpperCase());
  }
  for (const feature of before.features) {
    if (!after.features.some(entry => entry.id === feature.id)) add(feature.name, "On the sheet", "Removed");
  }
  const afterCalculated = calculatePcSheetPreview({ ...sheet, build: after });
  const spells = new Set(after.spellSources.flatMap(source => source.spells.map(spell => spell.id)));
  for (const spell of before.spellSources.flatMap(source => source.spells)) {
    if (!spells.has(spell.id) && !(option?.metadata.psionicSorcery && pcPsionicKeptSpell(afterCalculated.spells, spell))) {
      add(spell.name, "On the sheet", "Removed");
    }
  }
  for (const { name } of pcLostCounters(before, after)) add(name, "On the sheet", "Removed");
  // What the sheet calculates from the owner's effects (initiative, Jack of All Trades, speeds; 08-R7; attacks per action;
  // bonuses to saves and skills).
  const effects = (build: PcBuild) => {
    const calculated = calculatePcSheetPreview({ ...sheet, build });
    const jack = pcJackOfAllTrades(build);
    return {
      initiative: formatModifier(calculated.initiative.total),
      attacks: String(calculated.attacksPerAction), pactAttacks: calculated.pactWeapon?.attacks?.toString(),
      jack: jack ? JACK_TEXT[jack] : undefined,
      speeds: Object.entries(calculated.speeds).flatMap(([mode, feet]) => feet ? [`${mode} ${feet} ft`] : []).join(", "),
      modifiers: [
        ...ABILITY_ORDER.map(ability => [`${ABILITY_NAMES[ability]} save`, calculated.saves[ability]] as const),
        ...SKILL_ORDER.map(skill => [skillName(skill), calculated.skills[skill]] as const),
      ],
      passive: String(calculated.passivePerception.total),
      lines: ownerAttacks(calculated.attacks),
      pools: new Map(calculated.pools.map(pool => [pool.id, pool])),
    };
  };
  const [was, now] = [effects(before), effects(after)];
  // A pool rule leaves the stored counter alone, so what it changes shows only in the calculated one.
  for (const pool of after.pools) {
    const { id: poolId } = pool;
    const label = counter(pool);
    const [held, next] = [was.pools.get(poolId), now.pools.get(poolId)];
    if (!held || !next || !before.pools.some(pool => pool.id === poolId)) continue;
    if (!named.uses.has(poolId)) add(`${label} uses`, `${held.capacity}`, `${next.capacity}`);
    if (!named.recovery.has(poolId)) add(`${label} recovery`, recoveryLabel(held.recovery), recoveryLabel(next.recovery));
  }
  add("Initiative", was.initiative, now.initiative);
  // A save or skill is named when what the owners add to it changes; a training change has its own lines.
  const owned = ({ card, rank, proficiency }: PcCalculatedModifier) => `${card.total - card.own}/${rank === "half" ? proficiency : 0}`;
  for (const [index, [label, modifier]] of now.modifiers.entries()) {
    const held = was.modifiers[index][1];
    if (owned(held) !== owned(modifier)) add(label, formatModifier(held.total), formatModifier(modifier.total));
  }
  add("Passive Perception", was.passive, now.passive);
  add("Jack of All Trades", was.jack, now.jack);
  add("Speed", was.speeds, now.speeds);
  add("Attacks per action", was.attacks, now.attacks);
  add("Pact weapon attacks", was.pactAttacks, now.pactAttacks);
  for (const name of new Set([...was.lines.keys(), ...now.lines.keys()])) add(`${name} attack`, was.lines.get(name), now.lines.get(name));
  return changes;
}

/** Whether one of these options has no answer yet. One that is only read again keeps the answer it had. */
const isUnread = (ids: readonly number[], { options, failed }: PcCatalogDetails) => ids.some(id => !options.has(id) && !failed.has(id));

/**
 * Whether an update of the species or a lineage takes species benefits its lineage replaces and has not taken yet: the
 * server's own test on the same details. What goes depends on the other owners' claims, so only the server names it.
 * `unknown` when a detail cannot be read, or an answered lineage has no link here (one hidden from the player): the
 * server may take something or nothing (C13-R5).
 */
function useLineageTakes(catalog: PcCatalogAdapter, build: PcBuild, option: PcCatalogOptionDetail | undefined): { takes: boolean; unknown: boolean; loading: boolean; unread: boolean } {
  const speciesId = option?.kind === "species" || option?.kind === "lineage" ? build.species?.catalogId : undefined;
  const speciesIds = speciesId === undefined ? [] : [speciesId];
  const read = catalog.useDetails(speciesIds);
  const species = speciesId === undefined ? undefined : read.options.get(speciesId);
  const ids = species ? pcSpeciesLineageIds(species, build) : [];
  const lineages = catalog.useDetails(ids);
  const chain = species && pcLineageChain(species, ids, lineages.options);
  const key = species?.choices.find(choice => choice.kind === "lineage")?.key;
  const last = species && key !== undefined ? pcSelectedLineages(build, species.id, key).at(-1) : undefined;
  const unlinked = (last ? last.feature?.choices : build.species?.choices)
    ?.some(answer => answer.key === key && answer.selections[0] && answer.selections[0].catalogId === undefined) ?? false;
  const unknown = speciesId !== undefined && (!chain?.known || unlinked);
  const taken = new Set((build.species?.applied ?? []).flatMap(mark => replacedMark(mark)?.id ?? []));
  return {
    unknown,
    takes: !unknown && !!chain && chain.details.some(lineage => lineage.metadata.replacesParentGrants?.some(id => !taken.has(id))),
    loading: read.loading || lineages.loading,
    unread: isUnread(speciesIds, read) || isUnread(ids, lineages),
  };
}

/** One version of a feature's kept paragraphs, laid out as the reader shows them but without links. */
function RulesText({ label, paragraphs }: { label: string; paragraphs: string[] }) {
  return (
    <div className={styles.longText} role="group" aria-label={label}>
      <span className={styles.changeLabel}>{label}:</span>
      {paragraphs.length > 0 ? paragraphs.map((text, index) => <FeatureParagraph key={index} text={text} linked={false} />) : <p>none</p>}
    </div>
  );
}

/** A class's Ability Score Improvement is answered by the feat taken at its level, in Build. Adding its line would give nothing. A feat of that name is a real grant. */
const isImprovement = ({ apply, label }: PcAcquireLine) => apply?.kind === "feature" && apply.optionKind === "classFeature" && /^ability score improvement$/i.test(label);

/**
 * The sheet's build as the update of `ref` leaves it, and the lines it could also add. `read`: the other options its plan
 * reads. Undefined when the entry no longer links the option.
 */
function reviewedUpdate(sheet: PcSheet, ref: PcOriginRef, option: PcCatalogOptionDetail, read: ReadonlyMap<number, PcCatalogOptionDetail>) {
  // A feat with a slot for other held feats' spells offers their list from them.
  const slotFeats = option.metadata.featSpellSlot ? read : new Map<number, PcCatalogOptionDetail>();
  // A player's record says nothing of a granted spell the campaign cannot use: whether a held one stays only the save knows.
  const unlisted = option.authoring ? [] : pcUnlistedSpells(sheet.build, ref, option, slotFeats);
  const updated = refreshPcOrigin(sheet.build, ref, option, undefined, slotFeats, unlisted, sheet.ranger);
  if (!updated) return undefined;
  // An origin held from before its text was kept gets it with the update.
  const refreshed = ref === "species" || ref === "background"
    ? pcSettledOriginTexts(sheet.build, updated, new Map([[option.id, option]]), { newId: () => "preview-feature-text" as PcFeatureId, updated: ref })
    : updated;
  // Lines the update could also add. They start ticked, so an update read in haste loses nothing the character is due,
  // except the ones the player turned down or typed another value for.
  const extra = pcReviewLines(option, ref, { build: refreshed, entity: sheet.entity, options: read, leftOut: sheet.leftOutClassFeatures })
    .filter(line => isPcMissingLine(option, line) && !isImprovement(line));
  return { refreshed, unlisted, extra, unticked: pcUntickedLines(sheet, ref, option, extra) };
}

function DriftReview({ id, drift, catalog, onHold, onClose }: {
  id: string; drift: Drift; catalog: PcCatalogAdapter; onHold: () => void; onClose: () => void;
}) {
  const adapter = usePcSheetAdapter();
  const { sheet } = adapter;
  const command = useCommand();
  const catalogId = drift.origin.catalogId;
  const details = catalog.useDetails(catalogId === undefined ? [] : [catalogId]);
  const option: PcCatalogOptionDetail | undefined = catalogId === undefined ? undefined : details.options.get(catalogId);
  const readIds = option ? pcReviewOptionIds(option, drift.ref, sheet.build) : [];
  const read = catalog.useDetails(readIds);
  const lineage = useLineageTakes(catalog, sheet.build, option);
  // The review opens on fresh records. From then on a record read again does not close it: the preview of a ticked line
  // reads the option once more, and a review that closed for that would drop the preview and start over without end.
  const loading = lineage.loading || read.loading;
  const [opened, setOpened] = useState(false);
  if (!opened && option && !loading) setOpened(true);
  const reading = opened ? lineage.unread || isUnread(readIds, read) : loading;
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [keep, setKeep] = useState<Record<string, boolean>>({});
  /** After the update: the answers it dropped, what the lineage took from the species, and lost rules whose keeping was refused, with the build they came from. */
  const [answered, setDone] = useState<{ name: string; dropped: string[]; taken: string[]; gone?: string[]; unkept: LostRule[]; before: PcBuild }>();
  /** An update sent without an answer: the sheet as it was, to list what went if the next read shows it saved (C13-R6). */
  const [unanswered, setUnanswered] = useState<{ sheet: PcSheet; name: string; unkept: LostRule[] }>();
  const landed = unanswered && sheet.revisions.build > unanswered.sheet.revisions.build && !driftedOrigins(sheet).some(entry => entry.ref === drift.ref);
  const done = answered ?? (landed ? {
    name: unanswered.name, dropped: [], taken: [],
    gone: pcLostBenefits(unanswered.sheet, sheet).filter(name => !(option?.metadata.psionicSorcery && pcPsionicKeptSpell(sheet.calculated.spells, { name }))),
    unkept: unanswered.unkept, before: unanswered.sheet.build,
  } : undefined);

  const keepNow = async (rules: LostRule[], before: PcBuild, expected: number, build: PcBuild) => {
    const saved = await command.submit(() => adapter.saveBuild({ expectedRevision: expected, build: keepRules(build, rules, before) }), {
      describe: () => `${rules.map(rule => rule.label).join(", ")} kept as your own.`,
    });
    return saved?.kind === "ok";
  };

  const update = !done && option && !reading ? reviewedUpdate(sheet, drift.ref, option, read.options) : undefined;
  const ticked = (line: PcAcquireLine) => ticks[line.key] ?? !update?.unticked.has(line.key);
  const keys = (update?.extra ?? []).filter(ticked).map(line => line.key);
  // What the added features bring is worked out and sent as a save does it. Their own choices stay open.
  const additions = option && update ? updateAdditions(drift.ref, option, update.refreshed, keys, ticks) : { items: [], answers: NO_ANSWERS };
  const { preview } = useAcquirePreview(catalog, { build: update?.refreshed ?? sheet.build, entity: sheet.entity, previous: sheet.build, defaults: false, withoutHidden: true },
    additions.items, additions.answers);
  const brought = preview.nodes.flatMap(node => {
    const lines = node.depth > 0 ? node.lines.filter(view => view.state === "add") : [];
    return lines.length > 0 ? [{ node, lines }] : [];
  });

  if (done) {
    return (
      <div id={id} className={styles.review} role="region" aria-label={`${done.name} updated`}>
        <div role="alert" className={styles.dropped}>
          <p>{done.name} updated from the Compendium.</p>
          {done.dropped.length > 0 && (
            <>
              <p>These answers no longer fit and were dropped:</p>
              <ul>{done.dropped.map((message, index) => <li key={index}>{message}</li>)}</ul>
            </>
          )}
          {done.taken.length > 0 && (
            <>
              <p>The lineage replaced these benefits of the species:</p>
              <ul>{done.taken.map((message, index) => <li key={index}>{message}</li>)}</ul>
            </>
          )}
          {!!done.gone?.length && (
            <>
              <p>{sheet.entity.name} no longer has:</p>
              <ul>{done.gone.map(name => <li key={name}>{name}</li>)}</ul>
            </>
          )}
          {done.unkept.length > 0 && <p>{done.unkept.map(rule => rule.label).join(", ")} could not be kept.</p>}
        </div>
        <CommandNote command={command} />
        <div className={styles.actions}>
          {done.unkept.length > 0 && (
            <Button size="sm" variant="primary" disabled={command.locked} loading={command.pending} onClick={() => void (async () => {
              if (await keepNow(done.unkept, done.before, sheet.revisions.build, sheet.build)) {
                setDone({ ...done, unkept: [] });
              }
            })()}>
              Keep {done.unkept.map(rule => rule.label).join(", ")}
            </Button>
          )}
          <Button size="sm" onClick={onClose}>Done</Button>
        </div>
      </div>
    );
  }

  if (!option || reading) {
    return (
      <div id={id} className={styles.review} role="status">
        {details.loading || reading || catalogId === undefined ? "Reading the Compendium…" : "This option is not available to you now."}
      </div>
    );
  }
  if (!update) return <div id={id} className={styles.review} role="status">This entry no longer links the option.</div>;

  const { refreshed, unlisted, extra } = update;
  const changes = differences(sheet, refreshed, drift.ref, option);
  // Picks the update turns into outright grants: the feature stays, the answer goes (the server reports the same).
  const regranted = pcPicksNowGranted(sheet.build, drift.ref, option);
  const lost = lostRules(sheet.entity, sheet.build, refreshed);
  // Training the option gave and no longer has. Whether another owner still gives it only the server knows.
  const untaught = pcObsoleteGrantMarks(pcBuildOrigins(sheet.build).find(entry => entry.ref === drift.ref)?.origin, option).length > 0;
  const confirm = async () => {
    const before = sheet.build;
    const kept = lost.filter(rule => keep[rule.label]);
    // Stay on screen when the origin stops drifting, to report what the update dropped.
    onHold();
    const outcome = await command.submit(
      { kind: "refreshOrigin", originRef: drift.ref, ...updateCommandLines(option, keys, preview.requests), expected: { build: sheet.revisions.build } },
      { describe: () => `${option.name} updated from the Compendium.` },
    );
    setUnanswered(outcome?.kind === "failed" ? { sheet, name: option.name, unkept: kept } : undefined);
    if (outcome?.kind !== "ok") return;
    // Rules the player keeps are saved only once the update is in: a refused update keeps nothing.
    const unkept = kept.length > 0 && !await keepNow(kept, before, outcome.sheet.revisions.build, outcome.sheet.build) ? kept : [];
    const issues = outcome.sheet.refreshIssues ?? [];
    const taken = issues.filter(issue => issue.field === PC_REPLACED_FIELD).map(issue => issue.message);
    const dropped = issues.filter(issue => issue.field !== PC_REPLACED_FIELD).map(issue => issue.message);
    const gone = goneUnsaid(sheet, refreshed, outcome.sheet, issues.map(issue => issue.message), !!option.metadata.psionicSorcery);
    if (issues.length > 0 || gone.length > 0 || unkept.length > 0) setDone({ name: option.name, dropped, taken, gone, unkept, before });
    else onClose();
  };

  return (
    <div id={id} className={styles.review} role="region" aria-label={`Update ${drift.origin.name}`}>
      {changes.length > 0 ? (
        <ul className={styles.changes}>
          {changes.map(change => (
            <li key={change.label}>
              {typeof change.before !== "string" && typeof change.after !== "string" ? (
                <details>
                  <summary><span className={styles.changeLabel}>{change.label}</span> changed</summary>
                  <RulesText label="Before" paragraphs={change.before} />
                  <RulesText label="Now" paragraphs={change.after} />
                </details>
              ) : <><span className={styles.changeLabel}>{change.label}</span> {change.before} → <strong>{change.after}</strong></>}
            </li>
          ))}
        </ul>
      ) : !lineage.takes && !lineage.unknown && !untaught && !unlisted.length && !extra.length && <p className={styles.muted}>Only details the sheet does not show changed.</p>}
      {lineage.takes && <p>The lineage replaces benefits of the species. Update takes those the character still has and lists them.</p>}
      {lineage.unknown && <p>A lineage can replace benefits of the species. If this update takes any, it lists them.</p>}
      {unlisted.length > 0 && <p>Checked on save: {[...new Set(unlisted.map(spell => spell.name))].join(", ")}.</p>}
      {untaught && <p>The Compendium no longer gives some of this training. Update takes what nothing else gives, and lists it.</p>}
      <p className={styles.muted}>Your own text and the answers that still fit are kept.</p>
      {regranted.length > 0 && (
        <ul className={styles.changes} aria-label="Answers that reopen">
          {regranted.map(pick => <li key={`${pick.choiceKey}:${pick.selection.catalogId}`}>{pick.message}</li>)}
        </ul>
      )}
      {lost.map(rule => (
        <label key={rule.label} className={styles.check}>
          <input type="checkbox" checked={keep[rule.label] ?? false} onChange={event => setKeep({ ...keep, [rule.label]: event.target.checked })} />
          <span>{rule.label} came from the class's name and goes with this update. Keep it as your own {rule.poolId ? "counter" : "setting"}.</span>
        </label>
      ))}
      {extra.length > 0 && (
        <fieldset className={styles.extra}>
          <legend className={styles.changeLabel}>Also add</legend>
          {extra.map(line => (
            <label key={line.key} className={styles.check}>
              <input type="checkbox" checked={ticked(line)} onChange={event => setTicks({ ...ticks, [line.key]: event.target.checked })} />
              <span>{line.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {brought.map(({ node, lines }) => (
        <fieldset key={node.id} className={styles.extra}>
          <legend className={styles.changeLabel}>{node.option.name} also gives</legend>
          {lines.map(({ id: lineId, line, ticked: on, detail, reason }) => (
            <label key={lineId} className={styles.check}>
              <input type="checkbox" checked={on} onChange={event => setTicks({ ...ticks, [lineId]: event.target.checked })} />
              <span>{line.label}{line.kind !== "feature" && detail && ` (${detail})`}{reason && <span className={styles.muted}> {reason}</span>}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {preview.loading && <p role="status" className={styles.muted}>Reading the Compendium…</p>}
      <CommandNote command={command} />
      <div className={styles.actions}>
        <Button size="sm" variant="primary" disabled={command.locked || preview.loading} loading={command.pending} onClick={() => void confirm()}>
          Update {drift.origin.name}
        </Button>
        <Button size="sm" onClick={onClose}>Not now</Button>
      </div>
    </div>
  );
}
