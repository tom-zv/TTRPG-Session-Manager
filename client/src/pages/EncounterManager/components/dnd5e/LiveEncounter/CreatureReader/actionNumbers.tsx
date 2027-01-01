/**
 * The numbers of a creature action as controls. Each one is marked in the printed text before the sheet
 * splits it into paragraphs, lists and cells, so the mark stays with its own occurrence.
 */
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { importedAsWords } from "shared/domain/dnd5e/richText.js";
import { readActionFacts, type ActionDamage, type TextSpan } from "shared/domain/encounters/dnd5e/actionFacts.js";
import type { PrintedHit } from "../../Shared/printedDamage.js";
import styles from "./CreatureReader.module.css";

export type ActionNumber = { span: TextSpan } & (
  | { kind: "attack"; bonus: number }
  | { kind: "damage"; hit: Omit<PrintedHit, "name" | "text"> }
);

const AMOUNT = /(\d{1,4}) \((\d{1,2}d\d{1,3}(?: ?[+−-] ?\d{1,3})?)\)|(\d{1,2}d\d{1,3}(?: ?[+−-] ?\d{1,3})?)|(\d{1,3})/;
const TYPED_AMOUNT = new RegExp(String.raw`(${AMOUNT.source}) (?:magical )?([a-z]+) damage\b`, "gi");

/**
 * Where each part of a damage list prints its amount. Empty unless every part is found as it was read,
 * which leaves the whole list as text.
 */
function amountSpans(text: string, { parts, span }: ActionDamage): TextSpan[] {
  const found = [...text.slice(span.start, span.end).matchAll(TYPED_AMOUNT)];
  const agrees = found.length === parts.length && found.every((match, index) => {
    const [, , average, bracketed, bare, flat, type] = match;
    const part = parts[index]!;
    const dice = (bracketed ?? bare)?.replace(/ /g, "").replace("−", "-");
    const printed = average ?? flat;
    return type!.toLowerCase() === part.type && dice === part.dice
      && (printed === undefined ? undefined : Number(printed)) === part.average;
  });
  return agrees ? found.map(match => ({ start: span.start + match.index, end: span.start + match.index + match[1]!.length })) : [];
}

/** A lead-in is drawn outside the decorated text, so nothing in one is marked. */
const inLead = (text: string, { start }: TextSpan) => (text.slice(0, start).split("\n").at(-1)!.split("**").length - 1) % 2 === 1;

/** The numbers of the printed text that the board can use, in text order. */
function actionNumbers(name: string, text: string): ActionNumber[] {
  const { attack, hit, saves } = readActionFacts({ name, text });
  const numbers: ActionNumber[] = [];
  const damage = (list: ActionDamage, more: { condition?: string; save?: PrintedHit["save"] }) => {
    for (const span of amountSpans(text, list)) numbers.push({ kind: "damage", span, hit: { parts: list.parts, ...more } });
  };
  if (attack) numbers.push({ kind: "attack", ...attack });
  if (hit) {
    damage(hit, {});
    for (const alternative of hit.alternatives) damage(alternative, { condition: alternative.condition });
  }
  for (const { span, damage: list, ability, dc, onSuccess } of saves) {
    const save = { ability, dc, onSuccess };
    numbers.push({ kind: "damage", span, hit: { parts: list.parts, save } });
    damage(list, { save });
  }
  return numbers.filter(number => !inLead(text, number.span)).sort((a, b) => a.span.start - b.span.start);
}

const OPEN = "\uE000", CLOSE = "\uE001", FIRST = 0xE100;
const MARKED = /\uE000([\uE100-\uF8FF])([^\uE000\uE001]*)\uE001/;

interface Mention {
  tag: string;
  /** Where the words it shows stand in the text with every mention written out. */
  start: number;
  end: number;
}

/** The text with every rule, condition, creature and option mention written out, and those mentions. */
function writtenOut(stored: string) {
  const mentions: Mention[] = [];
  let shorter = 0;
  const words = importedAsWords(stored, { onWords: (at, tagLength, wordsLength) => {
    const start = at - shorter;
    mentions.push({ tag: stored.slice(at, at + tagLength), start, end: start + wordsLength });
    shorter += tagLength - wordsLength;
  } });
  return { words, mentions };
}

/**
 * The text with each number marked, `numbers` being placed in the written out words. A mention stays a tag
 * unless a number stands in it: then the number wins and the mention is written out, so no mark ever
 * crosses a tag.
 */
function mark(words: string, mentions: Mention[], numbers: ActionNumber[]): string {
  const kept = mentions.filter(mention => !numbers.some(({ span }) => span.start < mention.end && span.end > mention.start));
  /** `words` between two places, with the kept mentions of that stretch as tags again. */
  const stretch = (from: number, to: number) => {
    let text = "", at = from;
    for (const mention of kept) {
      if (mention.start < from || mention.end > to) continue;
      text += words.slice(at, mention.start) + mention.tag;
      at = mention.end;
    }
    return text + words.slice(at, to);
  };
  let marked = "", end = 0;
  numbers.forEach(({ span }, index) => {
    if (span.start < end) return;
    marked += `${stretch(end, span.start)}${OPEN}${String.fromCharCode(FIRST + index)}${words.slice(span.start, span.end)}${CLOSE}`;
    end = span.end;
  });
  return marked + stretch(end, words.length);
}

/** `Fire Breath (Recharge 5-6)` is Fire Breath, while `Claw (Bear Form)` keeps what sets it apart. */
export const actionLabel = (name: string) => name.replace(/\s*\((?:recharges?\b|costs?\b|\d+\s*\/)[^()]*\)\s*\.?\s*$/i, "").trim() || name;

function NumberControl({ label, title, onPress, children }: { label: string; title: string; onPress: () => void; children: ReactNode }) {
  return <span role="button" tabIndex={0} className={styles.number} aria-label={label} title={title}
    // The second press must not take the keyboard from the form the first one opened.
    onMouseDown={event => { if (event.detail > 1) event.preventDefault(); }}
    onClick={(event: MouseEvent<HTMLSpanElement>) => {
      // The second press of a double-click was for what stood there before the first.
      if (event.detail > 1) return;
      event.currentTarget.focus();
      onPress();
    }}
    onKeyDown={(event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      if (!event.repeat) onPress();
    }}>{children}</span>;
}

export type PressNumber = (number: ActionNumber, text: string) => void;

/**
 * The marked text of a stored action and how to draw its pieces; `rest` draws what is not a control. Null
 * when there is nothing to mark. A press gets the action as words. `beside`: what follows a number.
 */
export function numberedAction(name: string, stored: string, rest: (text: string) => ReactNode, press: PressNumber,
  beside?: (number: ActionNumber, text: string) => ReactNode) {
  if (stored.includes(OPEN) || stored.includes(CLOSE)) return null;
  const { words, mentions } = writtenOut(stored);
  const numbers = actionNumbers(name, words);
  if (!numbers.length) return null;
  const action = actionLabel(name);
  return {
    text: mark(words, mentions, numbers),
    decorate: (piece: string) => {
      const split = piece.split(MARKED);
      return split.map((part, index) => {
        if (index % 3 === 0) return <Fragment key={index}>{rest(part)}</Fragment>;
        if (index % 3 === 1) return null;
        const number = numbers[split[index - 1]!.charCodeAt(0) - FIRST]!;
        const title = number.kind === "attack" ? "Roll to hit" : number.hit.save ? "Open Damage and mark who saved" : "Roll and open Damage";
        const condition = number.kind === "damage" && number.hit.condition ? `, ${number.hit.condition}` : "";
        return <Fragment key={index}><NumberControl title={title} label={`${title}: ${action}, ${part}${condition}`} onPress={() => press(number, words)}>
          {number.kind === "attack" ? <strong className={styles.value}>{part}</strong> : rest(part)}
        </NumberControl>{beside?.(number, words)}</Fragment>;
      });
    },
  };
}
