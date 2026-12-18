import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { sourceProjection, type LibraryEffect } from "shared/DTO/effects/library.js";
import { resolveEffectSnapshot } from "shared/domain/dnd5e/effects/spec.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { compilePacks } from "src/imports/5etools/encounterEffects/compile.js";
import { enumerateInventory } from "src/imports/5etools/encounterEffects/inventory.js";
import { registry, unavailableGroups } from "src/imports/5etools/encounterEffects/registry.js";
import { installPacks } from "src/imports/5etools/encounterEffects/seed.js";
import { itemSources } from "../../fixtures/5eToolsItems.js";
import { createCompendium } from "../../support/compendium.js";
import { testDatabaseEnv } from "../../support/env.js";

const spell = { name: "Entangle", source: "XPHB", level: 1, school: "C", entries: ["Vines."],
  time: [{ number: 1, unit: "action" }], range: { type: "point", distance: { type: "feet", amount: 90 } },
  components: { v: true, s: true }, duration: [{ type: "timed", duration: { type: "minute", amount: 1 }, concentration: true }] };
const feat = { name: "Protection", source: "XPHB", entries: ["Use a shield."] };
const item = { name: "Orb of Dragonkind", source: "XDMG", rarity: "artifact", wondrous: true,
  entries: ["Call Dragons", "Spells"].map(name => ({ type: "entries", name, entries: ["Use the orb."] })) };
const monster = { name: "Dryad", source: "XMM", hp: { average: 22, formula: "5d8" },
  action: [{ name: "Multiattack", entries: ["Cast a spell."] }],
  spellcasting: [{ name: "Spellcasting", headerEntries: ["Use Charisma."] }] };

// Run the same journey without a mirror in ordinary integration suites.
async function installFixture(data: Record<string, unknown[]> = { spell: [spell], feat: [feat], item: [item], monster: [monster] },
  withoutEndings = false) {
  const scan = enumerateInventory([{ path: "fixture", data }]);
  const ids = new Set(scan.candidates.map(row => row.id));
  const packs = Object.values(registry).map(build => {
    const pack = build(scan.candidates);
    const effects = pack.effects.filter(row => row.preset.sources?.some(source => ids.has(source.candidateId)));
    return { ...pack, reviews: pack.reviews.filter(row => ids.has(row.candidateId)),
      // The pack as it was before the release rules.
      effects: withoutEndings ? structuredClone(effects).map(({ key, preset }) => {
        delete preset.endsWhen;
        for (const variant of preset.variants ?? []) delete variant.rules.endsWhen;
        return { key, preset };
      }) : effects };
  });
  return installPacks(compilePacks({ ...scan, ref: "fixture", inputDigest: packs[0].inputDigest }, packs));
}

async function installCore() {
  const { stdout } = await promisify(execFile)("server/node_modules/.bin/tsx", [
    "--tsconfig", "server/tsconfig.json", "server/src/imports/5etools/encounterEffects/seed.ts", "--install", "--strict",
  ], { env: { ...process.env, ...testDatabaseEnv, DOTENV_CONFIG_QUIET: "true" } });
  const result = JSON.parse(stdout) as Awaited<ReturnType<typeof installPacks>>;
  expect(result.installed).toHaveLength(2232);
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
  test(`${install.name} retains source identities and local edits across a rename and second install`, { timeout: 60000 }, async () => {
    const { send, campaign } = await createCompendium();
    await import5eToolsSpells([spell]);
    await import5eToolsItems(buildItemImportPlan(itemSources({ items: [item], groups: [], bases: [], variants: [] })),
      { revision: "fixture" });
    const plan = buildPcCatalogImportPlan({
      classFiles: [], races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
      feats: { feat: [feat] },
    });
    await import5eToolsPcCatalog(plan, { revision: "fixture", mode: "upsert", continueOnError: false });
    const [dryad] = (await import5eToolsEntities([monster])).results;
    expect(dryad.status).toBe("inserted");

    const first = await install();
    const ids = new Map(first.installed.map(({ importKey, id }) => [importKey, id]));
    expect(new Set(ids.values()).size).toBe(first.installed.length);
    const path = (key: string) => `/effects/${ids.get("core/" + key)}?campaignId=${campaign.id}`;
    const read = async (key: string) => (await send("get", path(key)).expect(200)).body as LibraryEffect;
    const entangle = "spells/entangle";
    const opened = await read(entangle);
    expect(opened.preset.sources).toEqual([{ candidateId: "2024|xphb|spell|entangle" }]);
    const edit = { revision: opened.revision, sourceProjection: sourceProjection(opened.preset),
      patch: { description: "Leave the vines in play." } };
    await send("put", path(entangle), edit).expect(200);
    await send("put", `/entities/${dryad.entityId}`, { data: { name: "Ash Guardian" } }).expect(200);
    expect(await install()).toEqual(first);
    await send("put", path(entangle), { ...edit, patch: { description: "Stale" } }).expect(409);

    const saved = await read(entangle);
    expect(saved).toMatchObject({ id: opened.id, revision: opened.revision + 1, gm: { locallyEdited: true },
      preset: { ...edit.patch, sources: opened.preset.sources } });
    expect(resolveMode(saved)).toMatchObject({ conditions: [], concentration: true, duration: { count: 10 } });
    expect(resolveMode(saved, "initial-failure")).toMatchObject({ conditions: [{ name: "restrained" }], duration: { count: 10 } });
    expect((await read("features/protection")).preset.sources).toEqual([{ candidateId: "2024|xphb|feat|protection" }]);
    const orb = await read("items/orb-of-dragonkind");
    expect(orb.preset.sources).toContainEqual({ candidateId: "2024|xdmg|item|orb%20of%20dragonkind/entries/call%20dragons" });
    expect(resolveMode(orb, "suggestion")).toMatchObject({ concentration: true, duration: { count: 4800 } });
    for (const [action, section] of [["multiattack", "action"], ["spellcasting", "spellcasting"]]) {
      const charm = await read(`monsters/dryad-${action}-cast-charm-monster`);
      expect(charm.preset.sources).toEqual([{ candidateId: `2024|xmm|monster|dryad/${section}/${action}` }]);
      expect(resolveMode(charm)).toMatchObject({ duration: { count: 14400 }, concentration: false,
        reminders: [{ text: expect.stringMatching(/recast.*harm/i) }] });
    }
  });
}

test("installing the release rules over the older pack keeps every key and ID and a local edit", { timeout: 60000 }, async () => {
  const bite = (name: string, action: string) => ({ name, source: "XMM", hp: { average: 22, formula: "5d8" },
    action: [{ name: action, entries: ["The target has the Grappled condition (escape 13)."] }] });
  const data = { monster: [bite("Ankheg", "Bite"), bite("Constrictor Snake", "Constrict")] };
  const { send, campaign } = await createCompendium();
  expect((await import5eToolsEntities(data.monster)).results.map(row => row.status)).toEqual(["inserted", "inserted"]);

  const before = await installFixture(data, true);
  const ids = new Map(before.installed.map(({ importKey, id }) => [importKey, id]));
  const path = (key: string) => `/effects/${ids.get("core/monsters/" + key)}?campaignId=${campaign.id}`;
  const read = async (key: string) => (await send("get", path(key)).expect(200)).body as LibraryEffect;
  const bound = (await read("ankheg-bite")).preset;
  expect(bound).not.toHaveProperty("endsWhen");
  const snake = await read("constrictor-snake-constrict");
  await send("put", path("constrictor-snake-constrict"), { revision: snake.revision, sourceProjection: sourceProjection(snake.preset),
    patch: { description: "Local note." } }).expect(200);

  const after = await installFixture(data);
  expect(after).toEqual(before);
  expect((await read("ankheg-bite")).preset).toMatchObject({ endsWhen: ["sourceDead", "sourceIncapacitated"] });
  const edited = await read("constrictor-snake-constrict");
  expect(edited).toMatchObject({ gm: { locallyEdited: true }, preset: { description: "Local note." } });
  expect(edited.preset).not.toHaveProperty("endsWhen");
  await send("post", `/effects/${ids.get("core/monsters/constrictor-snake-constrict")}/reset?campaignId=${campaign.id}`,
    { revision: edited.revision }).expect(200);
  expect((await read("constrictor-snake-constrict")).preset).toMatchObject({ endsWhen: ["sourceDead", "sourceIncapacitated"] });
});
