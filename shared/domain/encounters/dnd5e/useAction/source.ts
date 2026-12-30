import type { PcCatalogOptionDetail } from "../../../../DTO/pcCatalog/types.js";
import type { PcFeature, PcSpell } from "../../../../DTO/pcSheets/types.js";
import { importedAsWords } from "../../../dnd5e/richText.js";
import type { Spell } from "../../../dnd5e/spell.js";
import { hashOf } from "../pcTraining.js";
import { pcCatalogParagraphs } from "../pcAcquire/origins.js";
import type { UseBinding, UseRefusal, UseRefusalCode } from "./types.js";

/**
 * The records behind a sheet's copy, as the acting user may read them. A copy keeps its text when the Compendium changes,
 * so a sheet alone cannot say that the campaign still plays the printed rule.
 *
 * `sheet` is enough for a draft. To apply, the server reads the one record the use names in its own transaction and gives
 * it here, null when that user cannot read it.
 */
export type UseEvidence =
  | { from: "sheet" }
  | { from: "record"; spell: UseSpellRecord | null; agonizing?: UseOptionRecord | null; tome?: UseOptionRecord | null }
  | { from: "record"; option: UseOptionRecord | null };

export type UseSpellRecord = Pick<Spell,
  "id" | "name" | "source" | "level" | "origin" | "castingTime" | "range" | "duration" | "concentration" | "description" | "higherLevels">;
export type UseOptionRecord = Pick<PcCatalogOptionDetail, "id" | "name" | "source" | "origin" | "sections">;

export const refuse = (code: UseRefusalCode, message: string): UseRefusal => ({ code, message });
export const refused = (code: UseRefusalCode, message: string): Extract<UseBinding, { ok: false }> => ({ ok: false, refusal: refuse(code, message) });

/** Wording alone: links an import wrote read as their words, and line breaks count as spaces. */
export const useWords = (text: string) => importedAsWords(text).replace(/\s+/g, " ").trim();
export const useFingerprint = (...parts: (string | number | boolean)[]) =>
  hashOf(JSON.stringify(parts.map(part => typeof part === "string" ? useWords(part) : part)));

/** The details of a sheet's copy, or undefined for one that keeps only a link. */
export function spellCopyText({ name, source, level, details }: PcSpell): string | undefined {
  return details && useFingerprint(name, source ?? "", level, details.castingTime, details.range, details.duration,
    details.concentration === true, details.paragraphs.join(" "), (details.higherLevels ?? []).join(" "));
}

export const spellRecordText = (spell: UseSpellRecord): string => useFingerprint(spell.name, spell.source, spell.level,
  spell.castingTime, spell.range, spell.duration, spell.concentration, spell.description, spell.higherLevels ?? "");

export const featureCopyText = ({ source, paragraphs }: Pick<PcFeature, "source" | "paragraphs">): string =>
  useFingerprint(source.name, source.book ?? "", paragraphs.join(" "));

export const optionRecordText = (option: UseOptionRecord): string =>
  useFingerprint(option.name, option.source, pcCatalogParagraphs(option).join(" "));
