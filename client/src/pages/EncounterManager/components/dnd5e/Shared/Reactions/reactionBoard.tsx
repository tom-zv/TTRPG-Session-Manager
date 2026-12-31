import { useState } from "react";
import type { PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import type { EncounterReactions } from "shared/DTO/pcSheets/reactions.js";
import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { spend } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import { namedReactions } from "shared/domain/encounters/dnd5e/pcPlayEntries.js";
import { entity, state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { useAuth } from "src/app/contexts/AuthContext.js";
import { ALL_PC_COMMANDS, NERIS_IDS, nerisVoss, reprojectSheet } from "src/pages/Compendium/components/pcSheet/testSupport/fixtures.js";
import type { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { QuickSheetPanel, type SheetPlace } from "../../LiveEncounter/QuickSheet/QuickSheetPanel.js";
import { DnD5eEntityList } from "../DnD5eEntityList.js";

/** Test support: a roster beside the reader it opens, wired the way the live board wires them. */

export const NERIS = nerisVoss.entity.templateId;
export const BOARD = { campaignId: 11, encounterId: 101 };
export const feature = (id: string, name: string, extra: Partial<PcFeature> = {}): PcFeature =>
  ({ id: id as PcFeatureId, name, category: "other", source: { name: "Custom" }, paragraphs: [`${name} text.`], choices: [], timing: "reaction", ...extra });

/** Neris with Shield from her spells and named reaction features, one of them paid from Magical Cunning. */
export function reactiveNeris(patch: Parameters<typeof reprojectSheet>[1] = {}, build: Partial<PcSheet["build"]> = {}): PcSheet {
  return reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build,
      spellSources: nerisVoss.build.spellSources.map(source => ({ ...source, spells: source.spells.map(spell => spell.id !== NERIS_IDS.shield ? spell
        : { ...spell, details: { castingTime: "1 reaction", range: "Self", components: "V, S", duration: "1 round", concentration: false, paragraphs: [] } }) })),
      features: [...nerisVoss.build.features, feature("riposte", "Riposte", { poolIds: [NERIS_IDS.magicalCunningPool] }),
        feature("intercept", "Intercept"), feature("ward", "Ward"), feature("warding-two", "Ward")],
      playChoices: { actions: { riposte: false } }, ...build },
    context: { campaignId: BOARD.campaignId,
      authority: { kind: "live", encounterId: BOARD.encounterId, instanceId: 0, operationVersion: 1,
        vitals: { currentHp: 29, maxHp: 40, tempHp: 0, exhaustion: 0, conditions: [] },
        combat: { conditions: [], deathSaveSuccesses: 0, deathSaveFailures: 0, reactionSpent: false, isConcentrating: false } },
      capabilities: { editBuild: true, commands: ALL_PC_COMMANDS, liveActions: true } },
    ...patch,
  });
}

export const summaryOf = (...sheets: PcSheet[]): EncounterReactions =>
  ({ characters: sheets.map(sheet => ({ entityId: sheet.entity.templateId, reactions: namedReactions(sheet) })) });

export const fighter = (instanceId: number, extra: Partial<DnD5eEntity> = {}): DnD5eEntity => ({
  ...entity({ instanceId, templateId: 300 + instanceId, initiative: 20 - instanceId }),
  name: `Fighter ${instanceId}`, role: "pc", affiliation: "party", createdAt: "", ac: 12, hp: 10, copyNumber: 1,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral", controllerUserIds: [],
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  source: "homebrew", imported: false, locallyEdited: false, ...extra,
});
export const neris = (extra: Partial<DnD5eEntity> = {}) => fighter(0, { templateId: NERIS, name: "Neris Voss", ...extra });

/** The board's part of a reaction that Neris has spent. */
export const SPENT = { spends: spend({}, neris(), "reaction") };

export const encounterOf = (entities: DnD5eEntity[], extra: Partial<DnD5eEncounter> = {}): DnD5eEncounter => ({
  ...state(0), id: BOARD.encounterId, campaignId: BOARD.campaignId, name: "Ford", description: "", location: "", difficulty: "",
  status: "active", createdAt: "", initiativeOrder: entities.map(member => member.instanceId), entities, ...extra,
} as unknown as DnD5eEncounter);

export function ReactionBoard({ entities, controls, list, encounter, opened, admitted = true }: {
  entities: DnD5eEntity[];
  /** What a player controls. A GM's board leaves it out. */
  controls?: readonly number[];
  list?: Partial<React.ComponentProps<typeof DnD5eEntityList>>;
  encounter?: Partial<DnD5eEncounter>;
  opened?: number;
  admitted?: boolean;
}) {
  const { currentUser } = useAuth();
  const [open, setOpen] = useState(opened);
  const [places] = useState(() => new Map<number, SheetPlace>());
  if (!currentUser) return null;
  const gm = !controls;
  const shown = entities.find(member => member.instanceId === open);
  return <>
    <DnD5eEntityList entities={entities} initiativeOrder={entities.map(member => member.instanceId)} encounter={encounterOf(entities, encounter)}
      mode="live" gmView={gm} canMutate={gm} canControlEntity={member => gm || controls.includes(member.instanceId)}
      actions={{} as DnD5eEncounterActions} actionSource={{ kind: "unknown" }} onSelectEntity={setOpen} onOpenReactions={setOpen} selectedEntityId={open} {...list} />
    {shown && <QuickSheetPanel key={gm ? shown.instanceId : undefined} places={gm ? places : undefined} playerPlaces={gm ? undefined : places}
      restored={gm} entity={shown} openable={[shown]} userId={currentUser.id} isGm={gm} campaignId={BOARD.campaignId} encounterId={BOARD.encounterId}
      dock={{ placement: "sheet" }} onSwitch={setOpen} admitted={admitted} onClose={() => setOpen(undefined)} />}
  </>;
}
