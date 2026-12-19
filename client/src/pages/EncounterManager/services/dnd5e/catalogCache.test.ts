/* eslint-disable @tanstack/query/exhaustive-deps -- Deferred responses deliberately change for a fixed key to simulate races. */
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers';
import { act, waitFor } from '@testing-library/react';
import { QueryClient, QueryObserver, focusManager } from '@tanstack/react-query';
import { http } from 'msw';
import { test, vi } from 'vitest';
import type { DnD5eEntityDetails, DnD5eEntitySummary } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterState } from 'shared/domain/encounters/dnd5e/encounter.js';
import type { Spell } from 'shared/domain/dnd5e/spell.js';
import { SPELL_KEYS } from 'src/pages/Compendium/api/query/keys.js';
import { useSpell } from 'src/pages/Compendium/api/query/useSpellQueries.js';
import { reconcileSpellWrite } from 'src/pages/Compendium/api/query/spellCache.js';
import { json } from 'src/test/msw/handlers.js';
import { server } from 'src/test/msw/server.js';
import { renderHookWithProviders, testUser } from 'src/test/render.js';
import { ENTITY_KEYS } from '../../api/dnd5e/entities/query/keys.js';
import { PREP_KEYS } from '../../api/dnd5e/encounters/prepApi.js';
import { ENCOUNTER_KEYS } from '../../api/dnd5e/encounters/query/keys.js';
import DnD5eEntityApi from '../../api/dnd5e/entities/dnd5eEntityApi.js';
import { PC_SHEET_KEYS } from 'src/pages/Compendium/api/query/pcSheetKeys.js';
import { updateTemplateCache, removeTemplateCache, updateEntitySettingsCache, updateEntityControllersCache, reconcileScopeWrite, refreshDnD5eEncounterTemplates } from './entityTemplateCache.js';
import { entityTemplateQuery, loadEntityTemplates } from './entityTemplateLoader.js';

const entity = (id: number, name = `Entity ${id}`) => ({ templateId: id, name, role: 'pc', hp: 20, settings: { combat: { deathSaves: true } } }) as DnD5eEntityDetails;
const spell = { id: 1, name: 'Spell', level: 1, components: {}, classes: [], damageTypes: [], saves: [], aliases: [] } as unknown as Spell;
const viewer = { userId: 1, isGm: true, campaignId: null };
const scope = { viewer, isCurrent: () => true };
const entitySummaries = ENTITY_KEYS.summaries(viewer);
const spellIndex = SPELL_KEYS.index(viewer);
const spellDetail = SPELL_KEYS.detail(viewer, spell.id);
function client() { return new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity, retry: false } } }); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('mutations leave absent catalogs unseeded and keep existing entity summaries sorted', async () => {
  const qc = client();
  updateTemplateCache(qc, entity(1));
  await reconcileSpellWrite(qc, scope, { id: spell.id, spell, shared: false });
  assert.equal(qc.getQueryData(entitySummaries), undefined);
  assert.equal(qc.getQueryData(spellIndex), undefined);
  removeTemplateCache(qc, 1);
  assert.equal(qc.getQueryData(entitySummaries), undefined);
  qc.setQueryData(entitySummaries, [{ templateId: 2, name: 'Z' }, { templateId: 1, name: 'ZZ' }]);
  updateTemplateCache(qc, entity(1, 'A'));
  updateTemplateCache(qc, entity(3, 'B'));
  const summaries = qc.getQueryData<DnD5eEntitySummary[]>(entitySummaries);
  assert.deepEqual(summaries?.map(({ templateId, name }) => ({ templateId, name })), [
    { templateId: 1, name: 'A' }, { templateId: 2, name: 'Z' },
  ]);
  qc.clear();
});

test('visibility, campaign and uncached controller writes refresh the entity\'s cached PC sheets', () => {
  const qc = client();
  const gm = { userId: 1, isGm: true, campaignId: 4 };
  const sheet = PC_SHEET_KEYS.detail(gm, 7);
  const other = PC_SHEET_KEYS.detail(gm, 8);
  qc.setQueryData(sheet, {});
  qc.setQueryData(other, {});
  reconcileScopeWrite(qc, gm, 7, null, false);
  assert.equal(qc.getQueryState(sheet)?.isInvalidated, true);
  assert.equal(qc.getQueryState(other)?.isInvalidated, false);
  updateEntityControllersCache(qc, 8, { controllerUserIds: [2], controllerRevision: 1 });
  assert.equal(qc.getQueryState(other)?.isInvalidated, true);
  qc.clear();
});

test('older catalog and spell detail responses cannot undo authoritative writes', async () => {
  const qc = client();
  const old = deferred<unknown[]>();
  const read = qc.fetchQuery({ queryKey: entitySummaries, queryFn: () => old.promise }).catch(() => {});
  updateTemplateCache(qc, entity(1));
  old.resolve([{ templateId: 99 }]);
  await read;
  assert.equal(qc.getQueryData(entitySummaries), undefined);
  const index = deferred<unknown[]>();
  const detail = deferred<Spell>();
  const reads = [qc.fetchQuery({ queryKey: spellIndex, queryFn: () => index.promise }).catch(() => {}),
    qc.fetchQuery({ queryKey: spellDetail, queryFn: () => detail.promise }).catch(() => {})];
  await reconcileSpellWrite(qc, scope, { id: spell.id, spell, shared: false });
  index.resolve([{ id: 99 }]); detail.resolve({ ...spell, name: 'Old' });
  await Promise.all(reads);
  assert.equal(qc.getQueryData(spellIndex), undefined);
  assert.equal(qc.getQueryData<Spell>(spellDetail)?.name, 'Spell');
  qc.clear();
});

test('a canceled initial catalog load restarts for active consumers', async () => {
  const qc = client();
  const old = deferred<DnD5eEntityDetails[]>();
  let calls = 0;
  const observer = new QueryObserver(qc, { queryKey: entitySummaries, queryFn: () => ++calls === 1 ? old.promise : Promise.resolve([entity(1), entity(2)]) });
  const unsubscribe = observer.subscribe(() => {});
  updateTemplateCache(qc, entity(1));
  old.resolve([]);
  await tick();
  assert.equal(calls, 2);
  assert.equal(observer.getCurrentResult().data?.length, 2);
  unsubscribe(); qc.clear();
});

test('late assignment and edit replies keep the latest controllers in retained maps and details', () => {
  const qc = client();
  const key = [...ENCOUNTER_KEYS.entityTemplates(1), [1]];
  const older = { controllerUserIds: [2], controllerRevision: 1 };
  const latest = { controllerUserIds: [], controllerRevision: 2 };
  qc.setQueryData(key, { 1: { ...entity(1), ...older } });
  updateEntityControllersCache(qc, 1, latest);
  updateEntityControllersCache(qc, 1, older);
  updateTemplateCache(qc, { ...entity(1, 'Edited'), ...older });
  const expected = { ...entity(1, 'Edited'), ...latest };
  assert.deepEqual(qc.getQueryData(ENTITY_KEYS.template(1)), expected);
  assert.deepEqual(qc.getQueryData(key), { 1: expected });
  qc.clear();
});

test('settings update retained encounter maps even after individual template eviction', () => {
  const qc = client();
  const key = [...ENCOUNTER_KEYS.entityTemplates(1), [1]];
  qc.setQueryData(key, { 1: entity(1) });
  updateEntitySettingsCache(qc, 1, { combat: { deathSaves: false } });
  assert.equal(qc.getQueryData<Record<number, DnD5eEntityDetails>>(key)?.[1].settings?.combat?.deathSaves, false);
  qc.clear();
});

test('overlapping loads batch and deduplicate; canceled entity does not poison its batch neighbor', async () => {
  const qc = client();
  const old = deferred<DnD5eEntityDetails[]>();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  const calls: number[][] = [];
  DnD5eEntityApi.getEntityTemplatesByIds = async ids => { calls.push(ids); return old.promise; };
  try {
    const a = loadEntityTemplates(qc, [1, 2, 1]);
    const b = loadEntityTemplates(qc, [2]);
    await tick();
    updateTemplateCache(qc, entity(1, 'New'));
    old.resolve([entity(1, 'Old'), entity(2)]);
    const [first, second] = await Promise.all([a, b]);
    assert.deepEqual(calls, [[1, 2]]);
    assert.equal(first[1].name, 'New');
    assert.equal(second[2].name, 'Entity 2');
    assert.equal(qc.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(1))?.name, 'New');
  } finally { DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});

test('chunks stay bounded and missing templates fail; invalidated templates refresh', async () => {
  const qc = client();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  const counts: number[] = [];
  DnD5eEntityApi.getEntityTemplatesByIds = async ids => { counts.push(ids.length); return ids.filter(id => id !== 999).map(id => entity(id)); };
  try {
    await loadEntityTemplates(qc, Array.from({ length: 205 }, (_, i) => i + 1));
    assert.deepEqual(counts, [100, 100, 5]);
    await loadEntityTemplates(qc, [1]); assert.equal(counts.length, 3);
    await qc.invalidateQueries({ queryKey: ENTITY_KEYS.template(1), refetchType: 'none' });
    await loadEntityTemplates(qc, [1]); assert.equal(counts.length, 4);
    await assert.rejects(loadEntityTemplates(qc, [999]), /not found/);
    assert.equal(entityTemplateQuery(qc, 1).staleTime, Infinity);
  } finally { DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});

test('notification during join refresh schedules another read and keeps the latest template', async () => {
  const qc = client();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  const old = deferred<DnD5eEntityDetails[]>();
  let calls = 0;
  DnD5eEntityApi.getEntityTemplatesByIds = async () => ++calls === 1 ? old.promise : [entity(1, 'Latest')];
  try {
    const state = { entityStates: [{ templateId: 1 }] } as DnD5eEncounterState;
    const join = refreshDnD5eEncounterTemplates(qc, state);
    await tick();
    const notification = refreshDnD5eEncounterTemplates(qc, state, 1);
    old.resolve([entity(1, 'Old')]);
    await Promise.all([join, notification]);
    assert.equal(calls, 2);
    assert.equal(qc.getQueryData<DnD5eEntityDetails>(ENTITY_KEYS.template(1))?.name, 'Latest');
  } finally { DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});

test('canceling a pending map for an edit restarts it without hanging', async () => {
  const qc = client();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  const old = deferred<DnD5eEntityDetails[]>();
  DnD5eEntityApi.getEntityTemplatesByIds = async () => old.promise;
  const key = [...ENCOUNTER_KEYS.entityTemplates(1), [1]];
  const observer = new QueryObserver(qc, { queryKey: key, queryFn: ({ signal }) => loadEntityTemplates(qc, [1], signal) });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await tick();
    updateTemplateCache(qc, entity(1, 'Edited'));
    old.resolve([entity(1, 'Old')]);
    await tick();
    assert.equal(observer.getCurrentResult().data?.[1].name, 'Edited');
    assert.equal(observer.getCurrentResult().isFetching, false);
  } finally { unsubscribe(); DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});


test('time and focus do not refresh cached details; eviction makes the next reader fetch', async () => {
  let calls = 0;
  server.use(http.get('/api/dnd5e/spells/1', () => {
    calls++;
    return json({ spell });
  }));
  const initialProps: { id: number | null } = { id: spell.id };
  const { result, rerender, queryClient } = renderHookWithProviders(({ id }) => useSpell(id), {
    user: testUser(), initialProps,
  });
  queryClient.setDefaultOptions({ queries: { refetchOnWindowFocus: true, retry: false } });
  await waitFor(() => assert.equal(result.current.data?.name, spell.name));
  const later = Date.now() + 60 * 60 * 1000;
  const now = vi.spyOn(Date, 'now').mockReturnValue(later);
  try {
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await tick();
    });
    assert.equal(result.current.isStale, false);
    assert.equal(calls, 1);
    rerender({ id: null });
    queryClient.removeQueries({ queryKey: spellDetail });
    rerender(initialProps);
    await waitFor(() => assert.equal(result.current.data?.name, spell.name));
    assert.equal(calls, 2);
  } finally {
    now.mockRestore();
    focusManager.setFocused(undefined);
  }
});


test('a map waiting for another member uses a template refreshed in the meantime', async () => {
  const qc = client();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  const slow = deferred<DnD5eEntityDetails[]>();
  qc.setQueryData(ENTITY_KEYS.template(1), entity(1, 'Old'));
  DnD5eEntityApi.getEntityTemplatesByIds = async ids => ids.includes(2) ? slow.promise : [entity(1, 'Latest')];
  const key = [...ENCOUNTER_KEYS.entityTemplates(1), [1, 2]];
  const observer = new QueryObserver(qc, { queryKey: key, queryFn: ({ signal }) => loadEntityTemplates(qc, [1, 2], signal) });
  const unsubscribe = observer.subscribe(() => {});
  try {
    await tick();
    const refresh = refreshDnD5eEncounterTemplates(qc, { entityStates: [] } as unknown as DnD5eEncounterState, 1);
    await tick();
    slow.resolve([entity(2)]);
    await refresh;
    await tick();
    assert.equal(observer.getCurrentResult().data?.[1].name, 'Latest');
  } finally { unsubscribe(); DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});

test('a template notice marks the prep data stale, for every account and campaign', async () => {
  const qc = client();
  const original = DnD5eEntityApi.getEntityTemplatesByIds;
  DnD5eEntityApi.getEntityTemplatesByIds = async () => [entity(1, 'Level 5')];
  qc.setQueryData(PREP_KEYS.campaign(1, 11), { templates: [] });
  qc.setQueryData(PREP_KEYS.campaign(2, 12), { templates: [] });
  try {
    await refreshDnD5eEncounterTemplates(qc, { entityStates: [] } as unknown as DnD5eEncounterState, 1);
    assert.equal(qc.getQueryState(PREP_KEYS.campaign(1, 11))?.isInvalidated, true);
    assert.equal(qc.getQueryState(PREP_KEYS.campaign(2, 12))?.isInvalidated, true);
  } finally { DnD5eEntityApi.getEntityTemplatesByIds = original; qc.clear(); }
});
