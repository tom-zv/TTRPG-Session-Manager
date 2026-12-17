import type { BUILT_IN_VOCABULARY } from "shared/DTO/dnd5eLibrary/types.js";

export type ConditionCode = Exclude<typeof BUILT_IN_VOCABULARY.condition[number], "disease">;

/** Short reminders for the built-in conditions, worded to hold in both editions. A custom condition has only its name. */
export const CONDITION_REMINDERS: Readonly<Record<ConditionCode, string>> = {
  blinded: "Cannot see and fails any check that needs sight. Attacks against it have advantage; its own have disadvantage.",
  charmed: "Cannot attack or target the charmer with harmful abilities or magic. The charmer has advantage on social checks against it.",
  deafened: "Cannot hear and fails any check that needs hearing.",
  exhaustion: "Comes in levels that add up, each with a worse penalty. The sixth level kills.",
  frightened: "Disadvantage on ability checks and attacks while it can see the source of its fear. Cannot willingly move closer to it.",
  grappled: "Its speed is 0 and cannot increase. Disadvantage on attacks against anyone but the grappler (2024). Ends if the grappler is incapacitated or is moved out of reach.",
  incapacitated: "Cannot take actions or reactions. Concentration ends.",
  invisible: "Cannot be seen without magic or a special sense. Attacks against it have disadvantage; its own have advantage.",
  paralyzed: "Incapacitated, and cannot move or speak. Fails Strength and Dexterity saves. Attacks against it have advantage, and a hit from within 5 feet is a critical hit.",
  petrified: "Turned to a solid substance: incapacitated, cannot move or speak, and resists all damage. Fails Strength and Dexterity saves. Attacks against it have advantage.",
  poisoned: "Disadvantage on attacks and ability checks.",
  prone: "Can only crawl or stand up, which costs half its speed. Its attacks have disadvantage. Attacks against it have advantage from within 5 feet and disadvantage from farther away.",
  restrained: "Its speed is 0. Attacks against it have advantage; its own attacks and its Dexterity saves have disadvantage.",
  stunned: "Incapacitated. Fails Strength and Dexterity saves. Attacks against it have advantage.",
  unconscious: "Incapacitated, prone and unaware, and drops what it holds. Fails Strength and Dexterity saves. Attacks against it have advantage, and a hit from within 5 feet is a critical hit.",
};

export function conditionCode(name: string): ConditionCode | undefined {
  const code = name.trim().toLowerCase();
  return Object.hasOwn(CONDITION_REMINDERS, code) ? code as ConditionCode : undefined;
}

type Shape = { fill: string } & (
  | { d: string; stroke?: string; strokeWidth?: string; strokeLinejoin?: "round" }
  | { cx: string; cy: string; r: string }
);

export type Glyph = { shapes: Shape[] };
export type DetailedGlyph = Glyph & { colors: [string, string, string] };

// Approved SVG geometry in paint order. "gradient" resolves to the rendered instance's own fill.
export const compactIcons: Record<ConditionCode, Glyph> = {
  blinded: {
    shapes: [
      { fill: "#83c9fc", d: "M0 10L4 7L3 3L7 6L10 1L12 6Q16 5 20 10Q15 16 10 16Q4 16 0 10Z" },
      { fill: "#171929", d: "M3 10Q10 3.4 17 10Q10 17 3 10Z" },
      { fill: "#83c9fc", cx: "10", cy: "10", r: "4" },
      { fill: "#397ccb", d: "M8 16L12 16L10 19Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "1.1", strokeLinejoin: "round", d: "M1 17L17 1L19 1L19 3L3 19L1 19Z" },
    ],
  },
  charmed: {
    shapes: [
      { fill: "#8c55d5", d: "M10 19Q1 13 1 8Q1 1 7 4L10 7L13 4Q19 1 19 8Q19 13 10 19Z" },
      { fill: "#c3a0ff", d: "M10 16C9 15 0 9 3 5Q6 2 10 8Q14 2 17 5C20 9 11 15 10 16Z" },
      { fill: "#171929", d: "M10 15Q1 7 5 6L8 8Q5 8 10 15Z" },
      { fill: "#fff0c8", d: "M10 0L11.5 2L10 5L8.5 2Z M1 12L9 18L4 17Z M19 12L11 18L16 17Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "0.8", strokeLinejoin: "round", d: "M15 2L16 5L19 6L16 7.5L15 11L13.5 7.5L10 6L13.5 5Z" },
    ],
  },
  deafened: {
    shapes: [
      { fill: "#83c9fc", d: "M3 9C1 -2 18 -2 17 7Q17 10 13 13Q13 17 10 18Q5 20 4 14L6.5 13Q8 18 10 14Q10 11 13 9C19 1 4 1 5.5 9Z" },
      { fill: "#83c9fc", d: "M7 9Q6 5 10 5Q15 6 10 10L8 13L8 10L10 7Z" },
      { fill: "#ffcd79", d: "M5 17L8 15L11 17L8 20Z" },
      { fill: "#171929", cx: "8", cy: "17.4", r: "1" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "1", strokeLinejoin: "round", d: "M1 14L18 4L19 5L18 7L1 16Z" },
    ],
  },
  exhaustion: {
    shapes: [
      { fill: "#ffca6a", d: "M1 17L3 13Q3 6 9 4L11 6L8 9L5 17Z" },
      { fill: "#d27a32", d: "M1 17L5 12L8 11L5 17Z" },
      { fill: "#ffca6a", d: "M9 10L13 14L17 14L19 17H11L7 13Z" },
      { fill: "#ffca6a", d: "M10 7Q11 1 16 4L17 6L15 10L12 11L12 9L9 9Z" },
      { fill: "#171929", d: "M12 8L16 6L14 10Z" },
      { fill: "#fff0c8", d: "M1 10L0 5L3 3L3 7Z M5 5L5 1L8 1Z M18 9Q21 13 18 13Q15 13 18 9Z" },
      { fill: "#d27a32", d: "M3 18H19L14 19H5Z" },
    ],
  },
  frightened: {
    shapes: [
      { fill: "#8c55d5", d: "M1 17L3 10L2 6L8 3L10 1L12 3L18 6L17 10L19 17L14 15L10 20L6 15Z" },
      { fill: "#c3a0ff", d: "M4 9C4 1 16 1 16 9L13 13L12 17L10 18L8 17L7 13Z" },
      { fill: "#171929", d: "M5.5 10Q5.5 8 9 6Q9.5 11 5.5 10Z M14.5 10Q14.5 8 11 6Q10.5 11 14.5 10Z M8 14Q8 11 10 11Q12 11 12 14L10 17Z" },
      { fill: "#fff0c8", d: "M0 1L4 3L3 6Z M20 1L16 3L17 6Z" },
    ],
  },
  grappled: {
    shapes: [
      { fill: "#edb675", d: "M5 14L1 7L2 4L5 3L3 6L5 9L4 4L6 1L9 1L6 4L7 9L9 2L11 0L14 1L11 3L9 9L12 4L15 2L17 3L14 5L12 10L15 8Q19 5 20 10L17 9L13 15L10 16Z" },
      { fill: "#c56832", d: "M5 10L8 12L12 9L10 13L14 12L11 16L6 15Z" },
      { fill: "#171929", d: "M6 14L10 12L9 14Z" },
      { fill: "#ffcd79", d: "M3 15L11 17L10 20L2 18Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "0.8", strokeLinejoin: "round", d: "M7 14L9 17L6 19L5 16Z" },
    ],
  },
  incapacitated: {
    shapes: [
      { fill: "#ff92a1", d: "M9 5L13 1H19V7L14 11L15 8L11 9L13 6Z" },
      { fill: "#cb466f", d: "M12 9L18 3L17 7L14 10L15 8Z" },
      { fill: "#ff92a1", d: "M4 11L8 7L7 10L11 8L10 11L13 10L8 16Z" },
      { fill: "#cb466f", d: "M6 13L11 10L8 15Z" },
      { fill: "#ffcd79", d: "M1 8L4 9L11 16L12 19L8 17L6 15L3 19L0 17L4 13L2 12Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "1", strokeLinejoin: "round", d: "M4 13L6 11L9 14L7 16Z" },
      { fill: "#fff0c8", d: "M2 2L7 4L6 7Z M15 14L19 12L18 16Z" },
    ],
  },
  invisible: {
    shapes: [
      { fill: "#83c9fc", d: "M1 14L4 5L10 1L16 5L19 14L13 16L13 13L7 13L7 16Z" },
      { fill: "#397ccb", d: "M3 13L5 6L10 3L15 6L17 13L10 8Z" },
      { fill: "#171929", d: "M4 13Q5 8 10 5Q15 8 16 13L12 16H8Z" },
      { fill: "#ffcd79", d: "M1 13L8 15H12L19 13L15 17H5Z" },
      { fill: "#83c9fc", d: "M6 18H15L12 20H9Z" },
      { fill: "#fff0c8", d: "M17 0L18 2L20 3L18 4L17 6L16 4L14 3L16 2Z M9 8L10 10L13 11L10 12L9 14L8 12L6 11L8 10Z" },
    ],
  },
  paralyzed: {
    shapes: [
      { fill: "#ff92a1", cx: "10", cy: "3", r: "2.5" },
      { fill: "#ff92a1", d: "M7 7H13L14 12L12 11V18L11 19L10 13L9 19L8 18V11L6 12Z" },
      { fill: "#cb466f", d: "M7 7L10 8L13 7L11 12H9Z" },
      { fill: "#fff0c8", d: "M10 7L11 9L10 11L9 9Z" },
      { fill: "#ffcd79", d: "M3 1L0 11L3 10L1 18L7 6L3 7L6 2Z M17 1L20 11L17 10L19 18L13 6L17 7L14 2Z" },
    ],
  },
  petrified: {
    shapes: [
      { fill: "#cb466f", d: "M2 15L7 10L4 7V3L7 1H13L15 3V6L18 9L15 10V12L12 11V13L17 15Z" },
      { fill: "#ff92a1", d: "M2 15L8 11L5 8V3L8 1H13L15 3L14 6L17 9H14V11L11 10L10 13L16 15Z" },
      { fill: "#171929", d: "M7 1L9 4L7 6L11 11L10 6L12 4L10 1Z M12 6L15 5L13 7Z" },
      { fill: "#ffcd79", d: "M2 14H17L16 16H3Z" },
      { fill: "#ff92a1", d: "M5 17H15L17 19H3Z" },
    ],
  },
  poisoned: {
    shapes: [
      { fill: "#ffcd79", d: "M6 1H14L13 4H7Z" },
      { fill: "#7ad8ab", d: "M6 5H14V7Q21 10 16 18H4Q-1 10 6 7Z" },
      { fill: "#299676", d: "M3 12Q6 9 10 12L17 10L16 17H4Z" },
      { fill: "#171929", d: "M5 12Q5 9 10 9Q15 9 15 12Q15 14 12 15V17H8V15Q5 14 5 12Z" },
      { fill: "#fff0c8", cx: "8", cy: "12", r: "1.3" },
      { fill: "#fff0c8", cx: "12", cy: "12", r: "1.3" },
      { fill: "#ffcd79", d: "M4 17H16L15 19H5Z" },
      { fill: "#fff0c8", d: "M17 2L18 4L20 5L18 6L17 8L16 6L14 5L16 4Z" },
    ],
  },
  prone: {
    shapes: [
      { fill: "#edb675", cx: "3", cy: "10", r: "2.6" },
      { fill: "#edb675", d: "M6 8H11L14 5L20 11L18 13L14 9L12 13H6Z" },
      { fill: "#c56832", d: "M12 10L14 7L19 12L18 13L14 9L12 13H10Z" },
      { fill: "#171929", d: "M6 10L8 9L10 11L13 11L10 12Z M1 10L5 9V10L1 11Z" },
      { fill: "#ffcd79", d: "M1 14H19L17 16H3Z" },
      { fill: "#fff0c8", d: "M2 7L0 3L3 4Z M4 6L5 1L7 3Z M6 7L9 4L10 6Z" },
    ],
  },
  restrained: {
    shapes: [
      { fill: "#edb675", d: "M1 13L5 8H8L10 10L8 12L6.5 11L3.5 14L5 16L7 16L10 13L11.5 15L7 19H4L1 16Z M19 7L15 12H12L10 10L12 8L13.5 9L16.5 6L15 4L13 4L10 7L8.5 5L13 1H16L19 4Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "1.3", strokeLinejoin: "round", d: "M5 13L13 5L15 7L7 15Z" },
      { fill: "#ffcd79", d: "M1 2L5 3L7 7L3 6Z M19 18L15 17L13 13L17 14Z" },
    ],
  },
  stunned: {
    shapes: [
      { fill: "#cb466f", d: "M1 14Q-1 10 10 6Q24 1 17 10Q20 4 10 8Q0 13 5 13L14 11Q5 18 1 14Z" },
      { fill: "#ff92a1", d: "M5 0L7 4L12 5L8 8L9 12L5 10L1 12L2 8L0 5L4 4Z" },
      { fill: "#ffcd79", d: "M14 6L15 11L20 11L16.5 14L18 18L14 16L10 19L11 14L8 11L12 11Z" },
      { fill: "#fff0c8", d: "M14 0L15 2L18 3L15 4L14 6L13 4L11 3L13 2Z" },
    ],
  },
  unconscious: {
    shapes: [
      { fill: "#cb466f", d: "M1 16L2 12L1 8L4 3L10 2L16 9L19 13L16 14L18 17L8 18Z" },
      { fill: "#ff92a1", d: "M2 9Q6 1 13 8L13 11L10 15L7 16L3 13Z" },
      { fill: "#171929", d: "M3 8Q5 9.5 7 8Q5 12.5 3 8Z M8 9Q10 11 12.5 10Q10 14 8 9Z" },
      { fill: "#171929", cx: "6.5", cy: "12.8", r: "1.15" },
      { fill: "#ffcd79", d: "M1 15L8 17L15 15L19 17L7 19L2 18Z" },
      { fill: "#fff0c8", stroke: "#171929", strokeWidth: "0.8", strokeLinejoin: "round", d: "M11 1H19L15 6H19V8H11L15 3H11Z" },
    ],
  },
};

export const detailedIcons: Record<ConditionCode, DetailedGlyph> = {
  blinded: {
    colors: ["#fff1d8", "#83c9fc", "#397ccb"],
    shapes: [
      { fill: "#397ccb", d: "M6 49Q46 14 90 49Q48 87 6 49Z" },
      { fill: "gradient", d: "M2 47Q12 48 22 35L14 18L33 29L32 14L42 25L48 4L54 25L64 14L63 29L82 18L74 35Q84 48 94 47Q82 63 67 68L78 57Q49 79 18 57L29 68Q13 62 2 47Z" },
      { fill: "#171929", d: "M12 49Q46 12 84 49Q48 85 12 49Z" },
      { fill: "gradient", cx: "48", cy: "49", r: "15" },
      { fill: "#171929", d: "M48 34Q61 48 48 64Q35 48 48 34Z" },
      { fill: "#fff2ce", cx: "42", cy: "43", r: "3" },
      { fill: "#fff2ce", d: "M5 47Q35 11 66 32Q33 20 5 47Z M76 46L65 42L73 51Z M20 49L29 45L23 53Z" },
      { fill: "#83c9fc", d: "M41 71L48 76L55 71L48 91Z M22 75L30 69L33 76Z M65 75L69 69L75 77Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M4 88L38 47L83 6L92 3L87 15L47 58L11 89L4 91Z" },
      { fill: "#fff2ce", d: "M6 88L50 43L89 6L44 54Z" },
    ],
  },
  charmed: {
    colors: ["#fff1d8", "#c3a0ff", "#8c55d5"],
    shapes: [
      { fill: "#8c55d5", d: "M48 87C37 69 -2 54 6 28Q15 5 40 25L48 32L56 25Q81 5 90 28C98 54 59 69 48 87Z" },
      { fill: "gradient", d: "M48 81C41 70 9 54 10 32Q15 9 39 28L48 38L57 28Q81 9 86 32C87 54 55 70 48 81Z" },
      { fill: "#171929", d: "M48 75C38 63 5 44 19 28Q32 21 44 41Q22 27 23 41Q26 53 48 75Z M48 75Q68 52 73 39Q76 26 53 40Q71 18 78 30Q87 46 48 75Z" },
      { fill: "#c3a0ff", d: "M48 66Q42 54 31 47Q41 44 48 49Q55 44 65 47Q54 54 48 66Z" },
      { fill: "#fff2ce", d: "M48 3L53 14L48 25L43 14Z M26 6L36 11L36 19Z M70 6L60 11L60 19Z" },
      { fill: "#f5c27c", d: "M4 55Q20 70 38 73L30 75Q42 84 48 84Q54 84 66 75L58 73Q76 70 92 55Q83 71 69 76L77 78L56 85L48 94L40 85L19 78L27 76Q13 71 4 55Z" },
      { fill: "#fff2ce", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M70 18Q72 32 84 34Q72 36 70 49Q68 36 56 34Q68 32 70 18Z" },
      { fill: "#fff2ce", d: "M19 31Q24 23 35 30L26 30L18 39Z" },
    ],
  },
  deafened: {
    colors: ["#fff1d8", "#83c9fc", "#397ccb"],
    shapes: [
      { fill: "gradient", d: "M15 41C8 14 38 -3 63 6Q82 12 80 32Q80 47 64 56C54 64 62 79 45 86Q24 94 19 69L29 66Q35 86 46 73Q50 70 49 58Q49 48 60 41Q71 32 66 21Q54 5 32 19Q24 24 25 39Z" },
      { fill: "#83c9fc", d: "M30 40Q26 23 45 19Q64 17 62 33Q59 43 45 46Q38 48 43 59L35 66L30 52L33 41Q57 36 51 28Q42 22 30 40Z" },
      { fill: "#397ccb", d: "M74 47L80 35Q81 49 58 62Z M17 46L26 35L29 50L23 57Z" },
      { fill: "#f5c27c", d: "M32 78L41 74L50 80L46 89L37 94L29 88Z" },
      { fill: "#171929", d: "M38 79L44 82L39 89L34 85Z" },
      { fill: "#fff2ce", d: "M20 30Q26 1 61 9L48 11Q31 11 20 30Z M81 48L87 41L87 53L71 63Z M13 14L16 23L12 31L7 21Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M5 76L43 42L85 12L92 11L88 20L48 54L10 81L3 83Z" },
      { fill: "#fff2ce", d: "M6 80L48 44L89 13L48 49Z" },
    ],
  },
  exhaustion: {
    colors: ["#fff1d8", "#ffca6a", "#d27a32"],
    shapes: [
      { fill: "#d27a32", d: "M6 82L13 53L22 27L42 17L56 27L48 43L35 55L27 77L18 84Z" },
      { fill: "gradient", d: "M4 83L14 71L14 49Q19 25 43 20L50 29L34 33L23 52L40 40L25 59L19 76L13 82Z M29 77L36 57L46 49L60 66L80 69L91 79H55L39 67Z" },
      { fill: "#d27a32", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M37 49L49 38L66 62L60 70L55 69Z" },
      { fill: "gradient", d: "M45 47L50 43L63 62L58 66Z M58 65L81 68L90 74L84 76L64 72Z" },
      { fill: "gradient", d: "M49 34Q48 16 65 15Q78 14 82 30L74 48L61 53L57 42L45 40Z" },
      { fill: "#171929", d: "M61 36L75 30L69 46L63 48Z" },
      { fill: "#fff2ce", d: "M49 37Q65 36 78 25L75 31L65 36Z M10 49L5 26L14 16L16 33Z M21 23L22 8L33 4L29 16Z M43 13L46 4L52 6Z" },
      { fill: "#ffca6a", d: "M8 47L6 28L13 23Z M21 24L24 14L30 10Z M80 49Q92 65 80 64Q69 64 80 49Z" },
      { fill: "#171929", d: "M41 66L49 60L52 64L47 72Z" },
      { fill: "#f5c27c", d: "M32 87H87L68 91H17Z" },
    ],
  },
  frightened: {
    colors: ["#fff1d8", "#c3a0ff", "#8c55d5"],
    shapes: [
      { fill: "#8c55d5", d: "M11 79Q20 56 12 41Q6 22 27 14L25 6L42 14L48 4L54 14L71 6L69 14Q90 22 84 41Q76 57 85 79L72 71L74 88L59 80L48 94L37 80L22 88L24 71Z" },
      { fill: "#171929", d: "M14 60L23 38L48 16L73 38L82 60L67 53L64 73L53 83H43L32 73L29 53Z" },
      { fill: "gradient", d: "M23 37C25 7 71 7 73 37L68 54L60 61L56 80L48 86L40 80L36 61L28 54Z" },
      { fill: "#171929", d: "M29 47Q27 39 43 31Q45 51 29 47Z M67 47Q69 39 53 31Q51 51 67 47Z M39 66Q39 50 48 50Q57 50 57 66L52 77L48 73L44 77Z" },
      { fill: "#8c55d5", d: "M34 53L39 51L38 60Z M62 53L57 51L58 60Z M48 21L52 25L48 35L44 25Z" },
      { fill: "#fff2ce", d: "M19 13L5 5L12 17L7 16L18 26L16 18L21 20Z M77 13L91 5L84 17L89 16L78 26L80 18L75 20Z M10 33L3 28L7 43Z M86 33L93 28L89 43Z M35 42L40 37L38 43Z M61 42L56 37L58 43Z" },
      { fill: "#c3a0ff", d: "M21 54L17 68L25 63L25 69L30 60Z M75 54L79 68L71 63L71 69L66 60Z" },
    ],
  },
  grappled: {
    colors: ["#fff1d8", "#edb675", "#c56832"],
    shapes: [
      { fill: "gradient", d: "M17 83L20 66L12 49L4 33L8 20L21 15L17 24L14 30L22 40L20 20L27 8L41 4L35 13L30 19L32 34L38 12L47 4L59 5L49 13L44 32L54 13L65 8L75 13L65 16L59 23L56 40Q54 51 62 45L70 34Q83 25 93 39L82 39L76 52L67 58L60 70L49 76L45 91Z" },
      { fill: "#c56832", d: "M15 40L24 47L24 34L30 44L38 41L46 35L51 38L46 56L61 50L49 63L39 72L23 67Z" },
      { fill: "#171929", d: "M15 31L25 43L22 46Z M27 24L33 37L30 41Z M40 21L43 34L38 38Z M60 20L51 40L49 36Z M22 49Q27 58 42 45Q30 64 22 49Z M34 70Q41 56 60 54L45 61Z M30 10L37 7L32 12Z" },
      { fill: "#f5c27c", d: "M14 71L24 67L32 73L42 72L53 78L50 84L39 83L28 80L14 81Z" },
      { fill: "gradient", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M12 74L29 77L36 81L51 82L47 92L10 85Z" },
      { fill: "#fff2ce", d: "M19 16L12 24L8 24Z M37 6L28 14L27 10Z M58 5L49 10L46 7Z M74 13L62 15L66 11Z M91 37L80 36L75 34L83 32Z M19 79L33 83L42 83L43 87L28 84Z" },
      { fill: "#fff2ce", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M31 71L37 78L29 85L23 77Z" },
    ],
  },
  incapacitated: {
    colors: ["#fff1d8", "#ff92a1", "#cb466f"],
    shapes: [
      { fill: "gradient", d: "M43 24L62 5L92 3L88 33L67 55L70 39L55 42L60 31L44 35L51 26Z" },
      { fill: "#cb466f", d: "M60 30L91 4L86 32L69 50L74 36L61 38L65 30Z" },
      { fill: "#fff2ce", d: "M47 24L63 8L91 4L67 11L54 24Z M62 26L83 10L69 26Z" },
      { fill: "#171929", d: "M78 28L71 23L85 13Z M81 29L73 37L74 30Z" },
      { fill: "gradient", d: "M19 54L38 34L35 47L52 38L47 53L60 48L41 75Z" },
      { fill: "#cb466f", d: "M45 50L41 59L53 55L40 70L31 64Z" },
      { fill: "#fff2ce", d: "M20 53L35 39L32 49L27 51Z M36 51L49 43L40 54Z" },
      { fill: "#a36132", d: "M10 79L25 59L37 70L19 88Z" },
      { fill: "#f5c27c", d: "M14 75L22 80L18 85L10 81Z M17 71L20 67L27 74L25 77Z M22 65L25 62L33 69L30 73Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M6 40L17 41L23 51L43 70L56 78L58 90L48 84L41 84L30 70L21 61L10 56Z" },
      { fill: "#fff2ce", d: "M9 43L22 56L14 53Z M37 74L52 81L48 82Z" },
      { fill: "gradient", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M20 62L29 52L41 65L31 76Z M5 77L17 76L21 89L8 93L3 88Z" },
      { fill: "#fff2ce", d: "M27 63L30 58L35 65L31 69Z M8 81L15 80L12 87Z" },
      { fill: "#ff92a1", d: "M17 10L34 17L30 33Z M75 65L92 54L84 72Z M40 4L49 9L39 15Z M55 62L65 56L63 71Z" },
    ],
  },
  invisible: {
    colors: ["#fff1d8", "#83c9fc", "#397ccb"],
    shapes: [
      { fill: "#397ccb", d: "M7 70L19 31Q21 11 48 5Q75 11 77 31L89 70L79 66L82 74L58 80L64 69L32 69L38 80L14 74L17 66Z" },
      { fill: "gradient", d: "M11 62L22 28L33 12L48 5L63 12L74 28L85 62L59 74L66 53L48 29L30 53L37 74Z" },
      { fill: "#171929", d: "M20 62Q22 34 48 19Q74 34 76 62L56 77L40 77Z" },
      { fill: "#397ccb", d: "M15 51L30 19L47 9L37 20L27 32Z M81 51L66 19L49 9L59 20L69 32Z" },
      { fill: "#83c9fc", d: "M15 62L28 37L48 24L38 34L31 46L27 61L37 71Z M81 62L68 37L48 24L58 34L65 46L69 61L59 71Z" },
      { fill: "#f5c27c", d: "M11 64L39 74H57L85 64L76 72L56 78H40L20 72Z" },
      { fill: "gradient", d: "M24 80L46 82H75L62 87H34Z M38 90H62L46 94Z" },
      { fill: "#fff2ce", d: "M49 9L45 17L48 21L52 17Z M7 9L10 18L18 21L10 24L7 32L5 24L0 21L5 18Z M83 4L86 13L95 16L86 19L83 28L80 19L72 16L80 13Z" },
      { fill: "#83c9fc", d: "M37 38L41 46L49 48L41 50L37 57L35 50L28 48L35 46Z M56 54L59 58L63 60L59 62L56 66L54 62L50 60L54 58Z" },
    ],
  },
  paralyzed: {
    colors: ["#fff1d8", "#ff92a1", "#cb466f"],
    shapes: [
      { fill: "#cb466f", d: "M50 10L74 19L76 39L65 76L48 94L31 76L20 39L22 19Z" },
      { fill: "#171929", d: "M48 13L72 25L65 61L48 87L31 61L24 25Z" },
      { fill: "gradient", d: "M39 11Q40 4 48 4Q56 4 57 11L55 22L48 28L41 22Z M41 26L48 32L55 26L65 31L62 61L57 54L58 80L52 88L48 59L44 88L38 80L39 54L34 61L31 31Z" },
      { fill: "#cb466f", d: "M35 36L45 40L48 53L51 40L61 36L55 50L48 57L41 50Z M42 57L45 61L42 77Z M54 57L51 61L54 77Z" },
      { fill: "#171929", d: "M40 14L47 16L46 20L42 18Z M56 14L49 16L50 20L54 18Z" },
      { fill: "#f5c27c", d: "M44 44L48 36L52 44L48 50Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M18 5L4 48L17 44L9 84L31 31L17 36L29 9Z M78 5L92 48L79 44L87 84L65 31L79 36L67 9Z" },
      { fill: "#fff2ce", d: "M17 13L9 42L23 37L14 63L27 34L13 39Z M79 13L87 42L73 37L82 63L69 34L83 39Z" },
    ],
  },
  petrified: {
    colors: ["#fff1d8", "#ff92a1", "#cb466f"],
    shapes: [
      { fill: "#cb466f", d: "M12 70L33 52L23 40L20 17L32 6L61 3L74 15L72 32L82 43L74 46L72 58L57 55L60 61L79 69L76 77H13Z" },
      { fill: "gradient", d: "M20 71L37 51L23 35L24 14L40 5L59 4L72 16L70 31L80 43L70 44L70 54L55 51L51 60L68 68L73 72Z" },
      { fill: "#cb466f", d: "M42 53L52 49L48 68L35 73Z M20 33L16 23L22 9L40 4L59 5L73 14L60 18L51 30L36 29L36 38L29 43Z M57 34L70 30L62 42L68 46L54 45Z" },
      { fill: "#171929", d: "M56 28L71 25L65 33L61 33Z M40 4L49 20L41 30L49 50L34 30L42 20L33 5Z M38 23L24 21L40 30Z M72 47L62 47L69 50Z M26 70L42 55L35 69Z" },
      { fill: "#f5c27c", d: "M16 29L24 27L30 32L20 42Z M12 72H80L75 78H16Z" },
      { fill: "gradient", d: "M22 81H72L80 91H14Z M8 24L15 32L8 36Z M79 19L88 14L85 24Z" },
      { fill: "#171929", d: "M51 81L55 88L61 80Z" },
      { fill: "#fff2ce", d: "M61 7L69 13L58 15L51 22Z M29 7L23 18L23 12Z M19 74H65L32 76Z M22 83H48L21 86Z" },
    ],
  },
  poisoned: {
    colors: ["#fff1d8", "#7ad8ab", "#299676"],
    shapes: [
      { fill: "#a36132", d: "M32 6L64 6L61 22L35 22Z" },
      { fill: "#f5c27c", d: "M31 5L65 5L63 13L36 17Z" },
      { fill: "#171929", d: "M43 6L47 8L44 16Z M55 8L60 6L55 18Z" },
      { fill: "gradient", d: "M32 18H64L65 24L60 29L61 35C86 44 89 73 71 87L24 87C7 73 9 47 35 35L36 29L30 24Z" },
      { fill: "#171929", d: "M41 27L55 27L56 40Q85 54 68 80H28Q12 55 40 40Z" },
      { fill: "#299676", d: "M25 53Q38 45 49 51Q58 55 72 50Q82 68 68 80H28Q17 68 25 53Z" },
      { fill: "#7ad8ab", d: "M22 55L31 50L45 53L68 48L74 55L70 63L57 75L38 74L24 65Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M31 24H65L63 32L33 32Z M22 84H74L69 91H27Z" },
      { fill: "#171929", d: "M32 62Q32 48 48 48Q64 48 64 62Q64 70 56 71L55 78H41L40 71Q32 70 32 62Z" },
      { fill: "#fff2ce", d: "M37 61L46 63L43 68L38 66Z M59 61L50 63L53 68L58 66Z M46 72L48 68L50 72Z" },
      { fill: "gradient", cx: "46", cy: "41", r: "3" },
      { fill: "#7ad8ab", cx: "54", cy: "35", r: "2" },
      { fill: "#fff2ce", d: "M16 58Q19 44 38 37L30 44L22 53L17 66Z M34 20H61L50 22H36Z M78 23L81 32L89 35L81 38L78 46L75 38L67 35L75 32Z M16 11L18 17L25 19L18 21L16 27L14 21L8 19L14 17Z" },
    ],
  },
  prone: {
    colors: ["#fff1d8", "#edb675", "#c56832"],
    shapes: [
      { fill: "#c56832", d: "M11 65H93L79 72H29Z M28 77H71L46 83Z" },
      { fill: "gradient", d: "M28 61L29 44L55 43L69 25L93 57L89 62L69 43L59 61Z" },
      { fill: "#c56832", d: "M52 45L65 41L56 55L47 52Z M72 34L90 54L89 58Z" },
      { fill: "#f5c27c", d: "M5 64H90L82 68H9Z M53 43L60 43L59 61H52Z" },
      { fill: "gradient", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M27 45L34 39L44 44L45 53L36 60L27 57Z" },
      { fill: "#c56832", stroke: "#171929", strokeWidth: "2", strokeLinejoin: "round", d: "M30 47L41 45L49 54L65 56L71 61L45 63L33 57Z" },
      { fill: "gradient", d: "M45 55L65 57L69 61L46 60Z" },
      { fill: "gradient", cx: "13", cy: "50", r: "11" },
      { fill: "#171929", d: "M4 53L23 49L22 53L14 54L14 60L10 59L10 54Z M41 43L42 50L34 54L31 50Z" },
      { fill: "#fff2ce", d: "M5 49Q9 37 20 45Z M29 45L35 41L38 43Z M11 34L3 21L15 26Z M19 33L21 9L30 15Z M28 34L43 19L44 28Z" },
      { fill: "#f5c27c", d: "M66 28L70 22L76 32L72 38Z M73 41L77 36L88 48L84 51Z" },
    ],
  },
  restrained: {
    colors: ["#fff1d8", "#edb675", "#c56832"],
    shapes: [
      { fill: "#c56832", d: "M4 62L14 44L27 41L34 48L17 65L20 74L36 69L41 59L55 69L32 90L19 89L6 79Z M92 34L82 52L69 55L62 48L79 31L76 22L60 27L55 37L41 27L64 6L77 7L90 17Z" },
      { fill: "gradient", d: "M4 61L23 39L35 38L46 47L35 56L30 51L16 65L18 76L29 78L41 66L42 59L52 63L50 73L33 89L19 88L6 78Z M92 35L73 57L61 58L50 49L61 40L66 45L80 31L78 20L67 18L55 30L54 37L44 33L46 23L63 7L77 8L90 18Z" },
      { fill: "#171929", d: "M16 84L8 75L7 63L15 67Z M80 12L88 21L89 33L81 29Z M23 44L32 41L40 46L35 49L31 46Z M73 52L64 55L56 50L61 47L65 50Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "4", strokeLinejoin: "round", d: "M21 65L62 24L70 25L74 33L33 74L25 72Z" },
      { fill: "#a36132", d: "M26 70L69 27L70 33L32 71Z" },
      { fill: "#fff2ce", d: "M27 66L27 62L63 27L67 28Z" },
      { fill: "#fff2ce", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M8 10L31 16L39 31L24 28Z M88 86L65 80L57 65L72 68Z" },
      { fill: "#edb675", d: "M22 10L39 8L36 22Z M74 86L57 88L60 74Z" },
    ],
  },
  stunned: {
    colors: ["#fff1d8", "#ff92a1", "#cb466f"],
    shapes: [
      { fill: "#cb466f", d: "M4 62Q0 33 68 25C104 20 96 56 31 72L51 59Q106 24 59 32Q9 40 9 62Z" },
      { fill: "gradient", d: "M47 35C87 10 106 21 86 46L77 46Q103 16 47 35Z M19 46Q-14 82 54 56L58 66Q-17 91 6 53Z" },
      { fill: "#fff2ce", d: "M59 28Q83 15 91 25Q81 20 59 28Z M13 51Q-2 75 35 65Q1 79 13 51Z" },
      { fill: "gradient", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M24 4L31 22L50 25L35 36L39 55L24 44L8 55L14 36L1 23L18 22Z" },
      { fill: "#fff2ce", d: "M24 11L24 33L6 26L19 25Z M24 33L35 49L24 40Z" },
      { fill: "#cb466f", d: "M24 33L44 26L32 35L35 49Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M65 31L72 49L92 51L77 64L82 84L65 73L48 85L53 64L39 51L59 49Z" },
      { fill: "#fff2ce", d: "M65 37L65 60L46 54L61 52Z M65 61L77 78L65 69Z" },
      { fill: "#a36132", d: "M65 60L85 54L74 64L77 78Z" },
      { fill: "gradient", d: "M62 1L66 10L77 13L66 16L62 26L59 16L48 13L59 10Z M31 75L35 82L43 84L35 86L31 94L28 86L21 84L28 82Z" },
      { fill: "#fff2ce", cx: "44", cy: "9", r: "2" },
      { fill: "#f5c27c", cx: "82", cy: "10", r: "3" },
      { fill: "#f5c27c", cx: "14", cy: "80", r: "3" },
    ],
  },
  unconscious: {
    colors: ["#fff1d8", "#ff92a1", "#cb466f"],
    shapes: [
      { fill: "#cb466f", d: "M4 79L11 61L5 47L13 27L29 17L47 18L65 33L76 56L92 65L79 72L88 81L61 79L45 87L27 82L10 86Z" },
      { fill: "gradient", d: "M11 45Q26 18 41 24Q64 24 74 48L69 53L83 62L66 70L76 72L63 75L38 79L17 70Z" },
      { fill: "#171929", d: "M18 40L50 32L67 54L57 73L38 80L16 65Z" },
      { fill: "gradient", d: "M15 40L38 29L55 40L56 54L45 70L31 71L21 64Z" },
      { fill: "#cb466f", d: "M13 38L17 55L24 30L27 44L42 30L41 40L57 48L58 60L65 51L55 30L33 22Z" },
      { fill: "#171929", d: "M17 47Q22 52 31 47L26 54L21 54Z M35 49Q41 57 52 52L46 59L39 58Z" },
      { fill: "#171929", cx: "31", cy: "62", r: "3.4" },
      { fill: "#f5c27c", d: "M12 72Q41 87 67 76L82 84L23 87Z" },
      { fill: "gradient", d: "M13 47L5 42L10 19L24 9L43 13L53 24Q41 15 29 22L21 29Z" },
      { fill: "#fff2ce", d: "M11 43Q14 19 29 16L16 28Z M44 34L56 34L62 47Z M32 78L39 79L11 71Z" },
      { fill: "#f5c27c", stroke: "#171929", strokeWidth: "3", strokeLinejoin: "round", d: "M55 6H89L68 31L82 30L87 25L87 38H55L75 13H62L55 17Z" },
      { fill: "#fff2ce", d: "M57 8H84L62 32L79 10H58Z M74 44L78 51L85 54L78 56L74 65L71 56L63 54L71 51Z M43 1L46 6L52 8L46 10L43 17L40 10L35 8L40 6Z" },
    ],
  },
};
