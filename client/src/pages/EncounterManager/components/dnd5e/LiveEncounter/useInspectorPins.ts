import { useEffect, useState } from "react";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";

function readPins(key?: string): number[] {
  if (!key) return [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? [...new Set(value.filter((id): id is number => Number.isSafeInteger(id) && id >= 0))] : [];
  } catch {
    return [];
  }
}

/** Persist only GM instance IDs. A partial roster during rejoin cannot retire a pin. */
export function useInspectorPins(scope: string, key: string | undefined, members: DnD5eEntity[], resolved: boolean) {
  const [state, setState] = useState<{ scope: string; ids: number[]; selected?: number }>(
    () => ({ scope, ids: readPins(key) }),
  );
  const { ids, selected } = state;
  const byId = new Map(members.map(member => [member.instanceId, member]));
  const pins = ids.map(id => byId.get(id)).filter(member => member !== undefined);
  const active = pins.find(member => member.instanceId === selected);
  if (state.scope !== scope) setState({ scope, ids: readPins(key) });
  else if (resolved && pins.length !== ids.length) {
    setState({ scope, ids: pins.map(pin => pin.instanceId), selected: active?.instanceId });
  }
  useEffect(() => {
    if (!key || !resolved) return;
    try {
      if (ids.length) localStorage.setItem(key, JSON.stringify(ids));
      else localStorage.removeItem(key);
    } catch {
      // The current visit still owns its references when browser storage is unavailable.
    }
  }, [ids, key, resolved]);

  const select = (id?: number) => setState({ scope, ids, selected: id });
  const remove = (id: number) => setState({
    scope, ids: ids.filter(value => value !== id), selected: selected === id ? undefined : selected,
  });
  const pin = (id: number) => setState({
    scope, ids: key ? [...new Set([...ids, id])] : [id], selected: id,
  });
  return { pins, active, select, remove, pin };
}
