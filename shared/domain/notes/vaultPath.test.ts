import { describe, expect, test } from 'vitest';
import { assetContentType, validateAssetPath, validateNotePath } from './vaultPath.js';

describe('vault paths', () => {
  test('A nested note path such as "Campaign/Session 3.md" is accepted.', () => {
    expect(validateNotePath('Campaign/Session 3.md')).toBeNull();
    expect(validateNotePath('Campaign/Arc 1/NPCs/Mira.md')).toBeNull();
  });

  test('Paths with "..", a leading slash, a backslash, a NUL, an empty segment or a dot-prefixed segment such as ".obsidian/app.md" are refused.', () => {
    const refused = [
      '../secret.md',
      'Campaign/../../etc/passwd.md',
      'Campaign/./Session.md',
      '/etc/passwd.md',
      'Campaign\\Session.md',
      'Campaign/Ses\0sion.md',
      'Campaign//Session.md',
      'Campaign/',
      '.obsidian/app.md',
      'Campaign/.trash/Session.md',
      '.hidden.md',
      '',
    ];
    for (const path of refused) {
      expect(validateNotePath(path)).toEqual(expect.any(String));
      expect(validateAssetPath(path.replace(/\.md$/, '.png'))).toEqual(expect.any(String));
    }
    for (const path of [42, null, { toString: () => 'Maps/tavern.png' }]) {
      expect(validateNotePath(path)).toEqual(expect.any(String));
      expect(validateAssetPath(path)).toEqual(expect.any(String));
    }
    expect(validateNotePath('Campaign/../Session.md')).toMatch(/\.\./);
  });

  test('A note path must end in ".md".', () => {
    expect(validateNotePath('Campaign/Session 3')).toEqual(expect.any(String));
    expect(validateNotePath('Campaign/Session 3.txt')).toEqual(expect.any(String));
    expect(validateNotePath('Campaign/Session 3.MD')).toEqual(expect.any(String));
    expect(validateNotePath('Campaign/map.png')).toEqual(expect.any(String));
  });

  test('An asset path accepts png, jpg, jpeg, gif, webp and avif in any letter case and refuses svg and pdf.', () => {
    for (const extension of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif']) {
      expect(validateAssetPath(`Maps/tavern.${extension}`)).toBeNull();
      expect(validateAssetPath(`Maps/tavern.${extension.toUpperCase()}`)).toBeNull();
    }
    expect(validateAssetPath('Maps/tavern.Png')).toBeNull();
    for (const path of ['Maps/tavern.svg', 'Maps/tavern.SVG', 'Maps/handout.pdf', 'Maps/tavern', 'Maps/Session.md']) {
      expect(validateAssetPath(path)).toEqual(expect.any(String));
    }
  });

  test('Every accepted asset extension has an image content type.', () => {
    const mediaTypes = {
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      gif: 'image/gif',
      webp: 'image/webp',
      avif: 'image/avif',
    };
    for (const [extension, mediaType] of Object.entries(mediaTypes)) {
      expect(assetContentType(`Maps/tavern.${extension}`)).toBe(mediaType);
      expect(assetContentType(`Maps/tavern.${extension.toUpperCase()}`)).toBe(mediaType);
    }
  });
});
