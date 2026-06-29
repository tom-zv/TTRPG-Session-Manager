import { describe, expect, test } from 'vitest';
import {
  formatActionMarker,
  formatEffect,
  formatLinkCloseMarker,
  formatLinkOpenMarker,
  parseActionBody,
  parseEffect,
  validateAction,
} from './actionMarker.js';
import type { NoteAction, NoteEffect } from './types.js';

const block = { labelOptional: false };
const linkClose = { labelOptional: true };

/** The text between a marker's opening word and its closing "%%", as a scanner would pass it. */
function bodyOf(marker: string, opening: string): string {
  expect(marker.startsWith(opening)).toBe(true);
  expect(marker.endsWith('%%')).toBe(true);
  return marker.slice(opening.length, -2);
}

function errorOf(result: ReturnType<typeof parseActionBody> | ReturnType<typeof parseEffect>): string {
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.error;
}

const sfx = (id: number): NoteEffect => ({ type: 'sfx', id });

describe('action markers', () => {
  test('A body with a label and several effects parses to the label and the effects in order.', () => {
    expect(parseActionBody(' Tavern brawl :: playlist:3; ambience:5; sfx:41; macro:7; encounter:dnd5e/12', block)).toEqual({
      ok: true,
      value: {
        label: 'Tavern brawl',
        effects: [
          { type: 'playlist', id: 3 },
          { type: 'ambience', id: 5 },
          { type: 'sfx', id: 41 },
          { type: 'macro', id: 7 },
          { type: 'encounter', system: 'dnd5e', id: 12 },
        ],
      },
    });
  });

  test.each<[string, NoteEffect]>([
    ['playlist', { type: 'playlist', id: 3 }],
    ['playlist with a track index', { type: 'playlist', id: 3, trackIndex: 2 }],
    ['playlist with track index 0', { type: 'playlist', id: 3, trackIndex: 0 }],
    ['playlist with an index above the id limit', { type: 'playlist', id: 3, trackIndex: 2_147_483_648 }],
    ['ambience', { type: 'ambience', id: 5 }],
    ['ambience mix', { type: 'ambience', id: 5, fileIds: [42, 41] }],
    ['sfx', { type: 'sfx', id: 41 }],
    ['macro', { type: 'macro', id: 7 }],
    ['encounter', { type: 'encounter', system: 'dnd5e', id: 12 }],
    ['the largest id', { type: 'macro', id: 2147483647 }],
  ])('Every effect type survives format then parse unchanged, including a playlist track index: %s', (_name, effect) => {
    expect(parseEffect(formatEffect(effect))).toEqual({ ok: true, value: effect });

    const action: NoteAction = { label: 'Scene', effects: [effect] };
    expect(validateAction(action, block)).toEqual([]);
    expect(parseActionBody(bodyOf(formatActionMarker(action), '%%ttrpg'), block)).toEqual({ ok: true, value: action });
  });

  test('A playlist effect without a track index has no trackIndex.', () => {
    const parsed = parseEffect('playlist:3');
    expect(parsed).toEqual({ ok: true, value: { type: 'playlist', id: 3 } });
    expect(parsed.ok && 'trackIndex' in parsed.value).toBe(false);
  });

  test('An ambience mix lists member files after @ and keeps their order; malformed lists are refused.', () => {
    expect(parseEffect('ambience:5@41,42')).toEqual({ ok: true, value: { type: 'ambience', id: 5, fileIds: [41, 42] } });
    expect(formatEffect({ type: 'ambience', id: 5, fileIds: [42, 41] })).toBe('ambience:5@42,41');
    for (const list of ['', '41,', ',41', '41,,42', '41,41', '0', '-1', 'x', '41 42', '2147483648']) {
      expect(parseEffect(`ambience:5@${list}`).ok).toBe(false);
    }
    expect(errorOf(parseEffect('ambience:5@41,41'))).toContain('41');
    expect(errorOf(parseEffect('ambience:x@41'))).toContain("'x'");
  });

  test('A mix counts as the one ambience effect of an action.', () => {
    expect(errorOf(parseActionBody(' Scene :: ambience:5@41; ambience:6', block))).toContain('ambience');
  });

  test('An unknown effect type is refused and the message names it.', () => {
    expect(errorOf(parseEffect('playlst:3'))).toContain("'playlst'");
    expect(errorOf(parseActionBody(' Tavern :: ambience:5; playlst:3', block))).toContain("'playlst'");
  });

  test.each([
    ['zero', '0'],
    ['negative', '-3'],
    ['fractional', '3.5'],
    ['signed', '+3'],
    ['non-numeric', 'three'],
    ['empty', ''],
    ['above 2147483647', '2147483648'],
  ])('Ids that are zero, negative, fractional, signed, non-numeric or above 2147483647 are refused: %s', (_name, id) => {
    for (const type of ['playlist', 'ambience', 'sfx', 'macro']) {
      const error = errorOf(parseEffect(`${type}:${id}`));
      expect(error).toContain(type);
      expect(error).toContain(`'${id}'`);
    }
    expect(errorOf(parseEffect(`encounter:dnd5e/${id}`))).toContain(`'${id}'`);
    expect(errorOf(parseActionBody(` Tavern :: playlist:${id}`, block))).toContain(`'${id}'`);
  });

  test('An encounter effect needs a supported system and an id.', () => {
    expect(errorOf(parseEffect('encounter:pathfinder/12'))).toContain("'pathfinder'");
    expect(errorOf(parseEffect('encounter:12'))).toContain('encounter');
    expect(errorOf(parseEffect('encounter:dnd5e/'))).toContain('encounter');
    expect(errorOf(parseEffect('encounter:dnd5e'))).toContain('encounter');
    expect(parseEffect('encounter:dnd5e/12')).toEqual({ ok: true, value: { type: 'encounter', system: 'dnd5e', id: 12 } });
  });

  test('A second playlist, ambience or encounter in one action is refused.', () => {
    const duplicates: [type: string, body: string, effects: NoteEffect[]][] = [
      ['playlist', ' Scene :: sfx:1; playlist:3; playlist:4', [{ type: 'playlist', id: 3 }, { type: 'playlist', id: 4 }]],
      ['ambience', ' Scene :: sfx:1; ambience:5; ambience:6', [{ type: 'ambience', id: 5 }, { type: 'ambience', id: 6 }]],
      ['encounter', ' Scene :: sfx:1; encounter:dnd5e/1; encounter:dnd5e/2', [
        { type: 'encounter', system: 'dnd5e', id: 1 },
        { type: 'encounter', system: 'dnd5e', id: 2 },
      ]],
    ];
    for (const [type, body, effects] of duplicates) {
      const action: NoteAction = { label: 'Scene', effects: [sfx(1), ...effects] };
      expect(validateAction(action, block)).toContain(`At most one ${type} per action`);
      expect(errorOf(parseActionBody(body, block))).toBe(`At most one ${type} per action`);
    }
    expect(validateAction({ label: 'Scene', effects: [sfx(1), sfx(2), { type: 'macro', id: 1 }, { type: 'macro', id: 2 }] }, block)).toEqual([]);
  });

  test('More than ten effects, or none, are refused.', () => {
    const ten = Array.from({ length: 10 }, (_, i) => sfx(i + 1));
    expect(validateAction({ label: 'Scene', effects: ten }, block)).toEqual([]);
    expect(parseActionBody(` Scene :: ${ten.map(formatEffect).join('; ')}`, block).ok).toBe(true);

    const eleven = [...ten, sfx(11)];
    expect(validateAction({ label: 'Scene', effects: eleven }, block)).not.toEqual([]);
    expect(parseActionBody(` Scene :: ${eleven.map(formatEffect).join('; ')}`, block).ok).toBe(false);

    expect(validateAction({ label: 'Scene', effects: [] }, block)).not.toEqual([]);
    expect(parseActionBody(' Scene :: ', block).ok).toBe(false);
    expect(parseActionBody(' Scene ::', block).ok).toBe(false);
    expect(parseActionBody(' Scene :: sfx:1; ; sfx:2', block).ok).toBe(false);
  });

  test('A block label may not be empty, but a link-close label may.', () => {
    expect(parseActionBody(' :: sfx:41', block).ok).toBe(false);
    expect(parseActionBody('   :: sfx:41', block).ok).toBe(false);
    expect(validateAction({ label: ' ', effects: [sfx(41)] }, block)).not.toEqual([]);

    expect(parseActionBody(' :: sfx:41', linkClose)).toEqual({ ok: true, value: { label: '', effects: [sfx(41)] } });
    expect(parseActionBody(':: sfx:41', linkClose)).toEqual({ ok: true, value: { label: '', effects: [sfx(41)] } });
    expect(validateAction({ label: '', effects: [sfx(41)] }, linkClose)).toEqual([]);
  });

  test('A label containing "::" or "%%" or a line break is refused.', () => {
    for (const label of ['Bar::Brawl', 'Bar%%Brawl', 'Bar\nBrawl', 'Bar\r\nBrawl', '\nBar', 'Bar\r']) {
      expect(validateAction({ label, effects: [sfx(1)] }, block)).not.toEqual([]);
      expect(validateAction({ label, effects: [sfx(1)] }, linkClose)).not.toEqual([]);
      expect(parseActionBody(` ${label} :: sfx:1`, block).ok).toBe(false);
    }
    for (const body of [' Scene ::\r\nsfx:1', ' Scene :: sfx:1;\nsfx:2', ' Scene :: sfx:1\n']) {
      expect(errorOf(parseActionBody(body, block))).toMatch(/line break/i);
    }
    expect(errorOf(parseActionBody(' ::\nsfx:1', linkClose))).toMatch(/line break/i);
    expect(validateAction({ label: 'Bar: Brawl', effects: [sfx(1)] }, block)).toEqual([]);
  });

  test('Spaces around ";" and "::" are tolerated.', () => {
    expect(parseActionBody('   Tavern   ::   playlist:3 ;ambience:5   ;  sfx:41  ', block)).toEqual({
      ok: true,
      value: { label: 'Tavern', effects: [{ type: 'playlist', id: 3 }, { type: 'ambience', id: 5 }, sfx(41)] },
    });
    expect(parseActionBody('\tTavern\t::\tsfx:41', block)).toEqual({ ok: true, value: { label: 'Tavern', effects: [sfx(41)] } });
  });

  test('A marker built by formatLinkCloseMarker for an empty label omits the label and parses back.', () => {
    const action: NoteAction = { label: '', effects: [sfx(41), { type: 'playlist', id: 3, trackIndex: 1 }] };
    const marker = formatLinkCloseMarker(action);
    expect(marker).toBe('%%ttrpg] :: sfx:41; playlist:3@1%%');
    expect(parseActionBody(bodyOf(marker, '%%ttrpg]'), linkClose)).toEqual({ ok: true, value: action });

    const labelled: NoteAction = { label: 'Ring the bell', effects: [sfx(41)] };
    expect(parseActionBody(bodyOf(formatLinkCloseMarker(labelled), '%%ttrpg]'), linkClose)).toEqual({ ok: true, value: labelled });
    expect(formatLinkOpenMarker()).toBe('%%ttrpg[%%');
  });
});
