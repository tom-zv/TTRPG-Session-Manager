import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { sourceProjection, type LibraryEffect } from "shared/DTO/effects/library.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { compilePacks, familyOf } from "src/imports/5etools/encounterEffects/compile.js";
import { enumerateInventory } from "src/imports/5etools/encounterEffects/inventory.js";
import { families } from "src/imports/5etools/encounterEffects/packTypes.js";
import { registry, reviewed, unavailableGroups } from "src/imports/5etools/encounterEffects/registry.js";
import { installPacks } from "src/imports/5etools/encounterEffects/seed.js";
import { castSpell } from "../../fixtures/bookSpells.js";
import { createCompendium } from "../../support/compendium.js";

const spell = { name: "Entangle", source: "XPHB", level: 1, school: "C", entries: ["Vines."],
  time: [{ number: 1, unit: "action" }], range: { type: "point", distance: { type: "feet", amount: 90 } },
  components: { v: true, s: true }, duration: [{ type: "timed", duration: { type: "minute", amount: 1 }, concentration: true }] };
const feat = { name: "Protection", source: "XPHB", entries: ["Use a shield."] };

// Run the same journey without a mirror in ordinary integration suites.
async function installFixture() {
  const scan = enumerateInventory([{ path: "fixture", data: { spell: [spell], feat: [feat], item: [item] } }]);
  const ids = new Set(scan.candidates.map(row => row.id));
  const packs = families.map(family => {
    const pack = registry[family](scan.candidates.filter(row => familyOf(row) === family), castSpell);
    const effects = pack.effects.filter(row => row.preset.sources?.some(source => ids.has(source.candidateId)));
    return { ...pack, reviews: pack.reviews.filter(row => ids.has(row.candidateId)), effects };
  });
  return installPacks(compilePacks({ ...scan, ref: "fixture", inputDigest: packs[0].inputDigest }, packs));
}

async function installCore() {
  const { stdout } = await promisify(execFile)("server/node_modules/.bin/tsx", [
    "--tsconfig", "server/tsconfig.json", "server/src/imports/5etools/encounterEffects/seed.ts", "--install", "--strict",
  ], { env: { ...process.env, DOTENV_CONFIG_QUIET: "true" } });
  const result = JSON.parse(stdout) as Awaited<ReturnType<typeof installPacks>>;
  expect(result.installed).toHaveLength(Object.values(reviewed).reduce((sum, { effects }) => sum + effects, 0));
  expect(result.unavailable.filter(id => id.startsWith("legendaryGroup:"))).toEqual(unavailableGroups);
  return result;
}

function resolveMode({ preset }: LibraryEffect, variantKey?: string) {
  const result = resolveEffectSnapshot(preset, { variantKey });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

const installs = [installFixture];
if (process.env.CATALOG_CACHE && process.env.CATALOG_REF) installs.push(installCore);
for (const install of installs) {
  test(`${install.name} retains source identities and local edits across a second install`, { timeout: 60000 }, async () => {
    const { send, campaign } = await createCompendium();
    await import5eToolsSpells([spell]);
    const plan = buildPcCatalogImportPlan({
      classFiles: [], races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
      feats: { feat: [feat] },
    });
    await import5eToolsPcCatalog(plan, { revision: "fixture", mode: "upsert", continueOnError: false });

    const first = await install();
    const ids = new Map(first.installed.map(({ importKey, id }) => [importKey, id]));
    expect(new Set(ids.values()).size).toBe(first.installed.length);
    const path = (key: string) => `/effects/${ids.get("core/" + key)}?campaignId=${campaign.id}`;
    const read = async (key: string) => (await send("get", path(key)).expect(200)).body as LibraryEffect;
    const protection = "features/protection";
    const opened = await read(protection);
    expect(opened.preset.sources).toEqual([{ candidateId: "2024|xphb|feat|protection" }]);
    // A spell and an item hold what they do themselves, so nothing installs a copy.
    expect([...ids.keys()].filter(key => /^core\/(spells|items)\//.test(key))).toEqual([]);
    const edit = { revision: opened.revision, sourceProjection: sourceProjection(opened.preset),
      patch: { description: "Keep the shield up." } };
    await send("put", path(protection), edit).expect(200);
    expect(await install()).toEqual(first);
    await send("put", path(protection), { ...edit, patch: { description: "Stale" } }).expect(409);

    const saved = await read(protection);
    expect(saved).toMatchObject({ id: opened.id, revision: opened.revision + 1, gm: { locallyEdited: true },
      preset: { ...edit.patch, sources: opened.preset.sources } });
  });
}
