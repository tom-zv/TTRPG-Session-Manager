/** Which slot the next press fills: the unfilled one with the largest weight, the first on a tie. */
export function nextSlot(weights: readonly number[], placed: readonly string[]): number {
  let best = -1;
  weights.forEach((weight, index) => {
    if ((placed[index] ?? "") !== "") return;
    if (best === -1 || weight > weights[best]) best = index;
  });
  return best;
}

/** The slot a press on an unplaced ability takes over when every weight is placed: the most recently placed one (`last`), else the last filled. */
export function movableSlot(placed: readonly string[], last?: string): number {
  const named = last ? placed.indexOf(last) : -1;
  if (named !== -1) return named;
  for (let index = placed.length - 1; index >= 0; index -= 1) if ((placed[index] ?? "") !== "") return index;
  return -1;
}

/**
 * Pressing an ability: a placed one gives its weight back; otherwise it takes the next slot. When every
 * weight is placed, it takes over the most recently placed one (`last`), so the weight moves.
 */
export function pressAbility(weights: readonly number[], placed: readonly string[], ability: string, last?: string): string[] {
  const next = weights.map((_, index) => placed[index] ?? "");
  const at = next.indexOf(ability);
  if (at !== -1) {
    next[at] = "";
    return next;
  }
  const slot = nextSlot(weights, next);
  if (slot !== -1) next[slot] = ability;
  else {
    const moved = movableSlot(next, last);
    if (moved !== -1) next[moved] = ability;
  }
  return next;
}

/** Every offered ability placed, largest weight first: the answer a distribution as long as the list has. */
export function fillAll(weights: readonly number[], offered: readonly string[]): string[] {
  const order = weights.map((weight, index) => ({ weight, index })).sort((a, b) => b.weight - a.weight || a.index - b.index);
  const placed = weights.map(() => "");
  order.forEach(({ index }, position) => { placed[index] = offered[position] ?? ""; });
  return placed;
}
