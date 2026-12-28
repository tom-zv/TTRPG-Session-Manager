import type { PcBuild, PcClass, PcSheet, PcSheetCommand, PcSpell, PcSpellId } from "shared/DTO/pcSheets/types.js";
import { classCasting } from "../pcClassRules.js";
import { pcSpellKey, pcSpellMark, pcSpellMarks } from "../pcSpellGrants.js";
import { PC_LIMITS } from "../pcSheet.js";
import { wizardClass, wizardFeature } from "./features.js";
import { pcClassPreparations } from "../pcClassPreparations.js";
import { inBook, insufficient, reconcileWizards, unavailable, wizardSource, wizardState, withWizard, type WizardPlan } from "./state.js";
import { volumePrintings, wizardVolumeBuild, wizardVolumePlay } from "./volumes.js";
import { payForWriting, writingCost } from "./writing.js";

export interface WizardBookPick {
  /** The server has checked this printing against the owner's casting list, or the existing book for Mastery. */
  spell: PcSpell;
  masteryLine?: string;
}

export function classCantrips(build: PcBuild, entry: PcClass) {
  const marks = new Set(pcSpellMarks(entry.origin).filter(mark => mark.line === "level").map(mark => mark.id));
  return wizardSource(build, entry)?.spells.filter(spell => spell.level === 0 && marks.has(spell.id)) ?? [];
}

export function masteredSpells(build: PcBuild, entry: PcClass) {
  const marks = pcSpellMarks(wizardFeature(build, entry, "mastery")?.source);
  return wizardSource(build, entry)?.spells.filter(spell => spell.binding?.kind === "atWill"
    && marks.some(mark => mark.id === spell.id && mark.choice === pcSpellKey("spell-mastery-" + spell.level))) ?? [];
}

export function wizardBook(sheet: PcSheet, command: Extract<PcSheetCommand, { kind: "wizardBook" }>, pick?: WizardBookPick): WizardPlan {
  const { action } = command;
  const { build, play } = sheet;
  const entry = wizardClass(build, command.classId);
  const source = entry && wizardSource(build, entry);
  const next = pick?.spell;
  if (!entry || !source || !sheet.context.capabilities.editBuild || !next?.magic || next.spellId !== action.spellId
    || next.level > classCasting(entry).maxSpellLevel || !classCasting(entry).book) {
    return unavailable("Choose an available spell for this Wizard level.");
  }
  const state = wizardState(play, entry);
  const write = (spells: PcSpell[], changes: Partial<PcBuild> = {}) => ({
    ...build, ...changes, spellSources: build.spellSources.map(row => row === source ? { ...source, ritualFromSpellbook: true, spells } : row),
  });
  const swap = (id: PcSpellId, added: PcSpell, changes: Partial<PcBuild>) => {
    const result = write(source.spells.map(spell => spell.id === id ? { ...added, id } : spell), changes);
    const after = withWizard(play, { ...state, [action.kind]: undefined });
    const pages = wizardVolumeBuild(result, sheet.inventory.items);
    return { change: { build: result, play: pcClassPreparations(pages, reconcileWizards(pages, after)) } };
  };
  switch (action.kind) {
    case "copy": {
      const previous = source.spells.find(spell => spell.spellId === next.spellId && spell.inSpellbook);
      if (!next.level || (previous && (!state.missing?.includes(previous.id) || state.lost?.some(row => row.spells.includes(previous.id))))) return unavailable("Choose a new level 1+ spell.");
      if (action.from === "volume" && !sheet.inventory.items.some(row =>
        volumePrintings(row, previous ?? next, state).some(page => page.spellId === next.spellId))) {
        return unavailable("Choose a Wizard spell written in one of your attuned spellbooks.");
      }
      if (action.from === "library" && next.source?.toLowerCase() !== "xphb") return unavailable("The institution helps with Player’s Handbook spells.");
      if (action.quill && !wizardFeature(build, entry, "quill")) return unavailable("Wizardly Quill is unavailable.");
      const fromScroll = action.from === "scroll";
      if (fromScroll !== (action.arcana !== undefined)) return unavailable("Enter the Intelligence (Arcana) total only for a scroll.");
      const { gp, minutes } = writingCost(action.from, next.level, !!action.quill);
      const paid = payForWriting(play, gp, action.payment);
      if (!paid) return insufficient("You need " + gp + " GP for this spell.");
      const success = !fromScroll || action.arcana! >= 10 + next.level;
      const scroll = fromScroll ? success ? "success" as const : "failure" as const : undefined;
      const recorded = withWizard(paid, {
        ...state, lastCopy: { name: next.name, cost: gp, minutes, scroll },
        missing: success && previous ? state.missing?.filter(id => id !== previous.id) : state.missing,
      });
      if (!success || previous) return { change: { play: recorded } };
      if (source.spells.length >= PC_LIMITS.entries) return insufficient("The spell list is full.");
      // A copy belongs to this class, never to the level at which the player paid for it.
      const origin = { ...entry.origin, applied: [...entry.origin.applied ?? [], pcSpellMark(next.id, "book", 1, "classLevel")] };
      const classes = build.classes.map(row => row === entry ? { ...entry, origin } : row);
      const result = write([...source.spells, { ...next, inSpellbook: true, availability: "preparable" }], { classes });
      const pages = wizardVolumeBuild(result, sheet.inventory.items);
      return { change: { play: wizardVolumePlay(pages, recorded, sheet.inventory.items), build: result } };
    }
    case "cantrip": {
      const old = classCantrips(build, entry).find(spell => spell.id === action.replace);
      const mark = pcSpellMarks(entry.origin).find(row => row.id === old?.id);
      const record = mark && build.levels?.filter(row => row.classId === entry.id)[mark.level - 1];
      if (!state.cantrip || next.level !== 0 || !old?.spellId || !record?.spells.includes(old.spellId)
        || source.spells.some(spell => spell.spellId === next.spellId)) {
        return unavailable("Replace one of this class’s cantrips with a different one after a Long Rest.");
      }
      // Keep the local ID and the original award level, including its place in a multiclass history.
      const levels = build.levels?.map(row => row !== record ? row : {
        ...row, spells: row.spells.map(id => id === old.spellId ? action.spellId : id),
      });
      return swap(old.id, { ...next, availability: "learned" }, { levels });
    }
    case "mastery": {
      const owner = wizardFeature(build, entry, "mastery");
      const old = masteredSpells(build, entry).find(spell => spell.id === action.replace);
      const mark = pcSpellMarks(owner?.source).find(row => row.id === old?.id);
      if (!state.mastery || !owner || !old || !mark || !pick?.masteryLine || next.magic.castingUnit !== "action"
        || old.level !== next.level || old.spellId === next.spellId
        || !source.spells.some(spell => spell.spellId === next.spellId && inBook(state, spell))) {
        return unavailable("After a Long Rest, replace one mastered spell with a different action spell of the same level from your book.");
      }
      const key = "spell-mastery-" + next.level;
      const choices = owner.choices.map(choice => choice.key === key ? {
        ...choice, selections: [{ key: String(next.spellId), label: next.name, spellId: next.spellId }],
      } : choice);
      const replacement = pcSpellMark(old.id, pick.masteryLine, mark.level, "classLevel", key);
      const applied = owner.source.applied?.map(value => value === mark.mark ? replacement : value);
      const features = build.features.map(row => row === owner ? { ...owner, choices, source: { ...owner.source, applied } } : row);
      return swap(old.id, {
        ...next, availability: "alwaysPrepared", binding: old.binding, atWill: old.atWill, withSlot: old.withSlot, castLevel: old.castLevel,
      }, { features });
    }
  }
}
