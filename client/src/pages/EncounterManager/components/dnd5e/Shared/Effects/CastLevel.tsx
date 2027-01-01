import type { EffectOffer } from "shared/DTO/effects/library.js";
import { asksForSlot } from "shared/domain/dnd5e/spellEffect.js";

/** The slot a spell's effect was cast with. Asked only where a higher one changes the effect. */
export function CastLevel({ effect, value, change }: { effect?: EffectOffer; value?: number; change: (castLevel?: number) => void }) {
  if (!asksForSlot(effect)) return null;
  const { level } = effect;
  return <label>Slot level <select value={value ?? level} onChange={event => {
    const next = Number(event.target.value);
    change(next === level ? undefined : next);
  }}>
    {Array.from({ length: 10 - level }, (_, index) => <option key={index} value={level + index}>{level + index}</option>)}
  </select></label>;
}
