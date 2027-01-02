import { join } from "node:path";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ProposalCommand } from "shared/DTO/actionProposals.js";
import type { PcCatalogMetadata } from "shared/DTO/pcCatalog/types.js";
import { pcFeatureValueMark } from "shared/domain/encounters/dnd5e/pcFeatureValueMarks.js";
import { rangerFixture, favored } from "shared/domain/encounters/dnd5e/pcRanger.testSupport.js";
import type { UsesOption } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import type { PcFeatureId, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { Spell } from "shared/domain/dnd5e/spell.js";
import type { SpellCast } from "shared/domain/dnd5e/spellCast.js";
import type { LaterMoment } from "shared/domain/dnd5e/useRules.js";
import { changeEffects, type EffectChange } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { withFollowUps } from "shared/domain/encounters/dnd5e/combat/followUps.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { activeUse, bindLaterStep, bindUse, paymentOptions } from "shared/domain/encounters/dnd5e/useAction/bind.js";
import { isUseIntent } from "shared/domain/encounters/dnd5e/useAction/intent.js";
import { laterMoments, playerMaySend, resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import type { UseActionRequest, UseIntent } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { ALL_PC_COMMANDS, nerisVoss, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import { useCombatTargets } from "../../../../hooks/useCombatTargets.js";
import type { Board } from "../Effects/useEffectPicker.js";
import { newDraft, type UsePick } from "./useDraft.js";
import { entriesOf, UsePicker } from "./UsePicker.js";
import { UseForm } from "./UseForm.js";

// Every imported spell, as the pinned records have it, through the real form. It is answered by what is on the screen alone, so a
// question that the form does not show leaves its button closed and fails here. Needs the importer's cache, as spellRules.test.ts.

const root = join(import.meta.dirname, "../../../../../../../..");

let sent: ProposalCommand[] = [];
vi.mock("../../../../api/dnd5e/encounters/query/useProposals.js", () => ({
  useSendProposal: () => async (command: ProposalCommand) => { sent.push(command); return { ok: true }; },
}));
vi.mock("../../../../api/dnd5e/encounters/query/useDamagePreview.js", () => ({
  useDamagePreview: (input: { targetIds: number[] } | null) => ({ refresh: () => {}, ...(input ? { status: "ready", preview: {
    recipients: input.targetIds.map(targetId => ({ recipient: { instanceId: targetId, templateId: targetId }, facts: { targetId, status: "known", defenses: [] } })),
  } } : { status: "idle" }) }),
}));

vi.mock("src/pages/Compendium/api/query/usePcSheet.js", () => ({ usePcSheet: () => ({ data: undefined }) }));

const RUN = "11111111-1111-4111-8111-111111111111";
const CASTER = 1, ALLY = 2, DEAD = 9;
const members = [CASTER, ALLY, 3, 4, 5, 6, 7, 8, DEAD].map(id => ({
  ...nerisVoss.entity, ...entity({ instanceId: id, templateId: id, maxHp: 40, currentHp: id === DEAD ? 0 : 20, deathSaveFailures: id === DEAD ? 3 : 0 }),
  name: `Member ${id}`, role: id === CASTER || id === ALLY ? "pc" : "creature", affiliation: id === ALLY ? "party" : "enemy", controllerRevision: 0, controllerUserIds: [1], actions: [],
}) as unknown as DnD5eEntity);
const encounter = state(3, { id: 7, version: 1, entityStates: members });
const roster = rosterState(encounter);
/** The ally has two conditions that something can end. */
const effects = ["poisoned", "blinded"].reduce((now, name) => changeEffects(now, roster, { type: "apply", source: 3, targets: [{ instanceId: ALLY }],
  preset: { name, conditions: [{ name: name as "poisoned" }] } })!, normalizeEffects(roster));

function Form({ gm, spell, options, pick, effects, sheet, apply }: { gm: boolean; spell?: Spell; options?: UsesOption[]; pick: UsePick; effects: EffectsState; sheet: PcSheet; apply: (request: UseActionRequest) => void }) {
  const targets = useCombatTargets({
    ...(gm ? { gm: { campaignId: 1, encounterId: 7, runId: RUN, options: [], sidePanelElement: null, turnName: "", advancing: false, partyRevision: 0, retryRun: () => {}, graves: [], linked: () => undefined, nameOf: String } }
      : { player: { turnName: "" } }),
    scope: "board", phase: "running", members, seen: { version: 1, play: 1 }, actionSource: { kind: "unknown" }, heading: { current: null },
    actions: { combat: { useAction: async (request: UseActionRequest) => { apply(request); } } } as never,
  });
  const board = { viewer: { userId: 1, isGm: gm, campaignId: 1 }, encounterId: 7, reads: { run: RUN }, members, effects, impliedConditions: true, hpDisplay: () => "exact",
    dryRun: (command: EffectChange) => changeEffects(effects, roster, command) } as unknown as Board;
  if (!targets.draft) return <button onClick={() => targets.beginUse({ ids: [], use: { ...newDraft(), pick, actor: { instanceId: CASTER, templateId: CASTER, controllerRevision: 0 } } })}>Open</button>;
  return <UseForm board={board} targets={targets} actor={members[0]} pick={pick} sheet={sheet} records={{ spell, options }} />;
}

// Not static paths, so that the client's type check does not take in the server.
const { importedSpells } = await import(/* @vite-ignore */ join(root, "server/tests/fixtures/importedSpells.ts")) as {
  importedSpells: () => { name: string; source: string; level: number; savingThrow?: string[]; duration: { concentration?: true }[] }[] };
const { spellCastOf } = await import(/* @vite-ignore */ join(root, "server/src/imports/5etools/convert/spellRules.ts")) as { spellCastOf: (record: object) => SpellCast };
const spells = importedSpells().map((record, index): Spell => ({
  id: index + 1, name: record.name, source: record.source, level: record.level, school: "evocation", ritual: false, concentration: record.duration.some(row => row.concentration),
  castingTime: "1 action", castingUnit: "action", components: { v: true, s: true, m: false }, classes: [], damageTypes: [], saves: record.savingThrow ?? [], aliases: [], range: "", materialConsumed: false,
  duration: "", description: "", conditions: [], cast: spellCastOf(record), revision: 1, locallyEdited: false }));
const pickOf = ({ name }: Spell) => ({ kind: "spell", sourceId: "book" as never, entryId: name as never }) as const;
/** The effect that a cast of this spell left on the ally, or the notice that it ended there. */
function castBefore(spell: Spell, sheet: PcSheet, moment: LaterMoment) {
  const [{ casting }] = paymentOptions(sheet, sheet.calculated.spells[0]);
  const bound = bindUse(sheet, { runId: RUN, actor: { instanceId: CASTER, templateId: CASTER }, source: { ...pickOf(spell), spell: { id: spell.id, revision: 1 } },
    payment: { kind: "cast", casting }, rows: [], totals: [], effect: null, added: [] }, { spell });
  if (!bound.ok) throw new Error(bound.message);
  const state = changeEffects(effects, roster, { type: "apply", source: CASTER, targets: [{ instanceId: ALLY }], preset: { name: spell.name },
    origin: { kind: "spell", id: spell.id, revision: 1 }, active: activeUse(bound.use) })!;
  const app = state.applications.at(-1)!;
  if (moment !== "ends") return { state, app };
  const after = withFollowUps(state, changeEffects(state, roster, { type: "remove", applicationId: app.id, revision: app.revision })!, members);
  return { state: after, app: after.followUps![0] };
}
/** The caster's sheet is open in the running fight. */
const inFight: PcSheet["context"] = { campaignId: 1,
  authority: { kind: "live", encounterId: 7, instanceId: CASTER, operationVersion: 1, vitals: { currentHp: 20, maxHp: 40, tempHp: 0, exhaustion: 0, conditions: [] },
    combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false } },
  capabilities: { editBuild: true, commands: ALL_PC_COMMANDS, liveActions: true } };
const wizard = nerisVoss.build.classes[0];
/** A level 20 wizard with that one spell. A sheet with the whole book is slow to work out. */
const sheetWith = ({ name, level, id }: Spell) => reprojectSheet(nerisVoss, {
  build: { ...nerisVoss.build, features: [], pools: [], attacks: [], startingClassId: wizard.id,
    levels: Array.from({ length: 20 }, (_, index) => ({ level: index + 1, classId: wizard.id, spells: [] })), classes: [{ ...wizard, level: 20, spellcasting: "full" }],
    spellSources: [{ id: "book" as never, origin: { name: "Wizard" }, classId: wizard.id, ability: "int",
      spells: [{ id: name as never, name, level, availability: "alwaysPrepared", spellId: id }] }] },
  play: { ...nerisVoss.play, preparedSpellIds: [], spent: {} }, currentHp: undefined,
  context: inFight,
});

/** The dice a field shows, answered with their average. A field without dice takes any number. */
function answerOf(field: HTMLElement) {
  const [, count, sides, flat = "0"] = /(\d+)d(\d+)([+−]\d+)?/.exec(field.closest("div")?.parentElement?.textContent ?? "") ?? [];
  return count ? Math.floor(Number(count) * (Number(sides) + 1) / 2) + Number(flat.replace("−", "-")) : 5;
}

// Plain selectors, as asking for roles takes minutes over a whole book.
const all = <T extends HTMLElement>(within: ParentNode, selector: string) => [...within.querySelectorAll<T>(selector)];
const label = (element: Element) => element.getAttribute("aria-label") ?? element.textContent;

/** Answers what the form shows until there is nothing left to answer: the right people, half of them resisting, and the first of every choice. */
function answer(form: HTMLElement) {
  const lists = () => all(form, "[data-choose]");
  for (const index of lists().keys()) {
    const open = () => lists()[index].getAttribute("aria-expanded") === "true";
    if (!open()) fireEvent.click(lists()[index]);
    const limit = Number(/of (\d+)/.exec(lists()[index].parentElement!.textContent)?.[1] ?? 4);
    for (const { instanceId } of members.slice(1, 1 + limit)) {
      const box = all(form, "[role=checkbox]").find(row => label(row) === `Member ${instanceId}`);
      if (box?.getAttribute("aria-checked") === "false") fireEvent.click(box);
    }
    if (open()) fireEvent.click(lists()[index]);
  }
  all(form, "[role=group][aria-label^='Result for']").forEach((group, index) => {
    const marks = all(group, "button");
    if (!marks.some(mark => mark.getAttribute("aria-pressed") === "true")) fireEvent.click(index % 2 ? marks.at(-1)! : marks[0]);
  });
  for (const select of all<HTMLSelectElement>(form, "select")) {
    if (!select.value) fireEvent.change(select, { target: { value: [...select.options].find(option => !option.disabled)!.value } });
  }
  for (const field of all<HTMLInputElement>(form, "[data-amount]")) if (!field.value) fireEvent.change(field, { target: { value: String(answerOf(field)) } });
  for (const radios of Object.values(Object.groupBy(all(form, "[type=radio]"), field => field.closest("[role=group]")?.getAttribute("aria-label") ?? ""))) fireEvent.click(radios![0]);
}

/** Worked out once for each spell, as every attempt only reads them. */
const once = <T,>(make: (spell: Spell) => T) => {
  const made = new Map<number, T>();
  return (spell: Spell): T => {
    if (!made.has(spell.id)) made.set(spell.id, make(spell));
    return made.get(spell.id)!;
  };
};
const sheetOf = once(sheetWith);

const withMetamagic = once((spell: Spell) => {
  const sheet = sheetOf(spell), pool = "points" as PcManualPoolId;
  const source = { name: "Training", catalogId: 7 };
  const trained = reprojectSheet(sheet, { build: { ...sheet.build,
    features: [{ id: "training" as PcFeatureId, name: source.name, category: "class", classId: wizard.id, poolIds: [pool], choices: [], paragraphs: [], source }],
    pools: [{ id: pool, label: "Points", resourceKey: "points", capacity: 3, source, recovery: [{ on: "long", kind: "all" }] }],
  } });
  trained.featureCatalog = { 7: { kind: "classFeature", origin: "homebrew", revision: 1, uses: [
    { key: "heightened", name: "Heightened Spell", onCast: { group: "metamagic", change: "heightened" }, cost: { pool: "points", amount: 2 }, steps: [] },
    { key: "careful", name: "Careful Spell", onCast: { group: "metamagic", change: "careful" }, cost: { pool: "points", amount: 1 }, steps: [] },
  ] } };
  return trained;
});

afterEach(() => { cleanup(); sent = []; });

test("an already paid mark directs the player to return its payment before casting", () => {
  const sheet = rangerFixture(5);
  const [mark] = sheet.calculated.spells;
  sheet.huntersMarks = [{ sourceId: mark.sourceId, spellId: mark.id, printing: "revised" }];
  const entries = entriesOf(members[0], {} as Board, sheet);
  const { container, queryByRole } = render(<UsePicker entries={entries} choose={vi.fn()} />);
  expect(queryByRole("button", { name: /Hunter's Mark/ })).toBeNull();
  expect(container).toHaveTextContent(/Cast.*quarry.*Not on the board.*no mark on the board\? Return what you spent/i);
});

test.each([false, true])("Soul Cleave asks for the total heal only after confirming failed saves (failed %s)", async failed => {
  const metadata: PcCatalogMetadata = {};
  const key = "subclassFeature:soul cleave|demon hunter|wow|demon hunter|wow|3|wow";
  for (const [file, grant] of [["featureUses/index", "featureUseGrants"], ["featureValues", "featureValueGrants"]]) {
    const converter = await import(/* @vite-ignore */ join(root, "server/src/imports/5etools/convert", file + ".ts")) as Record<string, (id: string, data: PcCatalogMetadata) => void>;
    converter[grant](key, metadata);
  }
  const base = rangerFixture(7, 16), featureId = "cleave" as PcFeatureId;
  const source = { name: "Soul Cleave", catalogId: 7, applied: metadata.featureValues!.map(pcFeatureValueMark) };
  base.build.features.push({ id: featureId, classId: base.build.classes[0].id, source, category: "subclass", name: source.name, choices: [], paragraphs: [], poolIds: [favored] });
  Object.assign(base.build.pools[0], { resourceKey: "soul-fragments", label: "Soul Fragments" });
  const sheet = reprojectSheet(base, { context: inFight });
  const options = [{ id: 7, revision: 1, uses: metadata.uses }];
  sheet.featureCatalog = { 7: { kind: "subclassFeature", origin: "imported", revision: 1, uses: metadata.uses } };
  let sent: UseIntent | undefined;
  const { container, getByLabelText, queryByLabelText } = render(<Form gm options={options} pick={{ kind: "feature", featureId, use: "soul-cleave" }}
    effects={effects} sheet={sheet} apply={request => { sent = request.intent; }} />);
  fireEvent.click(container.querySelector("button")!);
  const choose = container.querySelector("[data-choose]")!;
  if (!choose) throw new Error(container.textContent ?? "No target picker");
  fireEvent.click(choose);
  for (const id of [2, 3]) fireEvent.click(all(container, "[role=checkbox]").find(row => label(row) === "Member " + id)!);
  fireEvent.click(choose);
  for (const row of all(container, failed ? "[data-mark=landed]" : "[data-mark=resisted]")) fireEvent.click(row);
  if (failed) {
    fireEvent.change(getByLabelText("Psychic damage"), { target: { value: "5" } });
    fireEvent.click(getByLabelText(/at least one creature failed/i));
    fireEvent.change(getByLabelText("Healing"), { target: { value: "6" } });
  }
  expect(!!queryByLabelText("Healing")).toBe(failed);
  fireEvent.click(container.querySelector("[data-submit]")!);
  await Promise.resolve();
  if (!sent) throw new Error(container.textContent ?? "No request");
  const bound = bindUse(sheet, sent, { options });
  if (!bound.ok) throw new Error(bound.message);
  const result = resolveUse(bound.use.rules, sent);
  if (!result.ok) throw new Error(result.message);
  expect(result.steps[0].rows.filter(row => row.damage.length)).toHaveLength(failed ? 2 : 0);
  expect(result.steps[1].rows[0].heal).toBe(failed ? 6 : undefined);
});

/** What is wrong with one spell, or nothing. */
async function attempt(spell: Spell, gm: boolean, moment?: LaterMoment): Promise<string | undefined> {
  const sheet = sheetOf(spell);
  const before = moment && castBefore(spell, sheet, moment);
  let request: UseActionRequest | undefined;
  sent = [];
  const { container: form } = render(<Form gm={gm} spell={spell} pick={before ? { kind: "laterStep", applicationId: before.app.id, moment: moment! } : pickOf(spell)} effects={before?.state ?? effects} sheet={sheet} apply={value => { request = value; }} />);
  fireEvent.click(form.querySelector("button")!);
  try {
    answer(form);
    const button = form.querySelector<HTMLButtonElement>("[data-submit]")!;
    if (button.disabled) return `closed: ${all(form, "[role=status], [role=alert]").map(row => row.textContent).join(" | ")}`;
    fireEvent.click(button);
    await Promise.resolve();
    const [command] = sent;
    const intent: UseIntent | undefined = request?.intent ?? (command?.kind === "send" ? command.intent : undefined);
    if (!intent) return "nothing was sent";
    if (!isUseIntent(intent)) return "the wrong shape was sent";
    const bound = before ? bindLaterStep(before.app, intent) : bindUse(sheet, intent, { spell });
    if (!bound.ok) return bound.message;
    const result = resolveUse(bound.use.rules, intent);
    if (!result.ok) return result.message;
    // The GM's marks are the one thing a player leaves open.
    const open = result.open.filter(({ kind, step }) => gm || kind !== "outcome" || bound.use.rules.steps[step].test?.kind === "attack");
    if (open.length) return `open: ${open.map(row => row.kind).join(", ")}`;
    return !gm && !playerMaySend(bound.use.rules, intent) ? "a player may not send this" : undefined;
  } finally { cleanup(); }
}

describe.skipIf(spells.length === 0)("every imported spell can be cast from what its form shows", () => {
  // In parts, so that a busy machine reaches no time limit.
  const parts = [0, 1, 2].flatMap(part => ([["the GM", true, false], ["a player", false, false], ["the GM later on", true, true]] as const)
    .map(([who, gm, later]) => ({ who, gm, later, part })));
  test.each(parts)("by $who, part $part", async ({ gm, later, part }) => {
    const failed: Record<string, string> = {};
    for (const spell of spells.filter((_, index) => index % 3 === part)) for (const moment of later ? laterMoments(spell.cast) : [undefined]) {
      const wrong = await attempt(spell, gm, moment);
      if (wrong) failed[[spell.name, spell.source, moment].join(" ")] = wrong;
    }
    expect(failed).toEqual({});
  }, 60_000);

  test.each(["Bigby's Hand", "Symbol"])("%s keeps both options for a printed save outside the steps", name => {
    const spell = spells.find(row => row.name === name)!;
    const { container } = render(<Form gm={false} spell={spell} pick={pickOf(spell)} effects={effects} sheet={withMetamagic(spell)} apply={() => undefined} />);
    fireEvent.click(container.querySelector("button")!);
    const ticks = all<HTMLInputElement>(container, '[aria-label="Metamagic"] input[type=checkbox]');
    expect(ticks).toHaveLength(2);
    for (const tick of ticks) {
      fireEvent.click(tick);
      expect(container).toHaveTextContent(/at the table|table decides/i);
      expect(container).not.toHaveTextContent(/no targets marked|under Adjust/i);
      fireEvent.click(tick);
    }
  });

  // Vary who is asked, at what moment, and what they roll for. Reuse the form for both ticks.
  const shapes = Map.groupBy(spells, ({ cast: { steps, effect } }) => JSON.stringify([
    steps.map(({ targets, when, test, results }) => [targets.who, targets.who === "creatures" && !!targets.count,
      when, test?.kind, results.map(row => row.kind)]),
    !!effect?.saves?.length, !!effect?.variants?.length,
  ]));
  test.each([true, false])("target options for each spell shape (GM %s)", gm => {
    const offered = new Map<string, number>(), areas = new Set<string>();
    for (const group of shapes.values()) {
      const spell = group.find(row => row.name === "Web" || row.name === "Fireball") ?? group[0];
      const { container } = render(<Form gm={gm} spell={spell} pick={pickOf(spell)} effects={effects} sheet={withMetamagic(spell)} apply={() => undefined} />);
      try {
        fireEvent.click(container.querySelector("button")!);
        const ticks = all<HTMLInputElement>(container, '[aria-label="Metamagic"] input[type=checkbox]');
        offered.set(spell.name, ticks.length);
        for (const tick of ticks) {
          fireEvent.click(tick);
          expect(tick).toBeChecked();
          expect(container.querySelector("[data-submit]")).toBeInTheDocument();
          if (container.querySelector('[aria-label="Heightened target"]')) areas.add(spell.name);
          fireEvent.click(tick);
        }
      } finally { cleanup(); }
    }
    expect(offered.get("Fireball")).toBe(2);
    expect(offered.get("Web")).toBe(2);
    expect(areas.has("Web")).toBe(true);
  }, 60_000);

  test.each([["Haste", "One more action a turn"], ["Stoneskin", "Resistance to Bludgeoning, Piercing, and Slashing damage"]])("the form says what %s gives", (name, given) => {
    const spell = spells.find(row => row.name === name)!;
    const { container } = render(<Form gm spell={spell} pick={pickOf(spell)} effects={effects} sheet={sheetWith(spell)} apply={() => undefined} />);
    fireEvent.click(container.querySelector("button")!);
    expect(container).toHaveTextContent(given);
    cleanup();
  });

  test("no spell is missing", () => { expect(spells).toHaveLength(649); });
});
