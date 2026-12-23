import {
  GiAngelWings, GiCrossedSwords, GiDeathSkull, GiDragonHead, GiDrop, GiFire, GiHeartBeats, GiHourglass, GiLightningStorm,
  GiMoon, GiPoisonBottle, GiScrollUnfurled, GiShield, GiSnowflake1, GiSparkles, GiSpellBook, GiSun, GiSwapBag, GiVineWhip, GiWarlockEye,
} from "react-icons/gi";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { conditionCode } from "src/components/CombatEffects/conditionIcons.js";
import styles from "./EffectIcon.module.css";

const icons = {
  sparkles: GiSparkles, shield: GiShield, fire: GiFire, frost: GiSnowflake1, lightning: GiLightningStorm,
  skull: GiDeathSkull, heart: GiHeartBeats, drop: GiDrop, sun: GiSun, moon: GiMoon, eye: GiWarlockEye,
  swords: GiCrossedSwords, poison: GiPoisonBottle, wings: GiAngelWings, hourglass: GiHourglass, vines: GiVineWhip,
};
const tints = { blue: "--accent-text", green: "--success", gold: "--warning", red: "--danger-text", white: "--text-primary" };
export const EFFECT_GLYPHS = Object.keys(icons);
export const EFFECT_TINTS = Object.keys(tints);

const glyphIcon = (glyph?: string) => glyph && Object.hasOwn(icons, glyph) ? icons[glyph as keyof typeof icons] : undefined;
export const tintColor = (tint?: string) =>
  `var(${tint && Object.hasOwn(tints, tint) ? tints[tint as keyof typeof tints] : tints.blue})`;

export function EffectIcon({ glyph, tint }: Pick<EffectPreset, "glyph" | "tint">) {
  const Icon = glyphIcon(glyph) ?? GiSparkles;
  return <span className={styles.icon} style={{ color: tintColor(tint) }} aria-hidden="true"><Icon /></span>;
}

// The same icons as the Compendium's own sections.
const categoryIcons = new Map([["spell", GiSpellBook], ["item", GiSwapBag], ["monster", GiDragonHead], ["feature", GiScrollUnfurled]]);

type EmblemProps = Pick<EffectPreset, "glyph" | "tint" | "category"> & { condition?: string; large?: boolean };

/** The chosen icon. Without one, the effect's first condition, then what kind of record it comes from. */
export function EffectEmblem({ glyph, tint, category, condition, large = false }: EmblemProps) {
  const chosen = glyphIcon(glyph);
  const code = chosen || !condition ? undefined : conditionCode(condition);
  const Icon = chosen ?? categoryIcons.get(category?.trim().toLowerCase() ?? "") ?? GiSparkles;
  return (
    <span className={`${styles.emblem} ${large ? styles.large : ""}`} aria-hidden="true"
      style={{ "--emblem-color": tintColor(tint) } as React.CSSProperties}>
      {code ? <ConditionIcon code={code} size={large ? 38 : 18} decorative /> : <Icon />}
    </span>
  );
}
