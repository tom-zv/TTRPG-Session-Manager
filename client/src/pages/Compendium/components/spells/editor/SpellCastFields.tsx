import React, { useMemo } from "react";
import { validateSpellCast } from "shared/domain/dnd5e/spellCast.js";
import { RulesEditContext, type RulesEdit } from "../../useRules/RulesEdit.js";
import { UseRulesFields } from "../../useRules/UseRulesFields.js";
import { useActiveSpellEdit } from "./SpellEditContext.js";

/** What casting the spell does and leaves. */
export const SpellCastFields: React.FC = () => {
  const { draft: { cast, level, duration }, commit } = useActiveSpellEdit();
  const edit = useMemo((): RulesEdit => ({
    owner: "spell", id: "cast", before: "castingTime", rules: cast, level: Number(level), duration, validate: validateSpellCast,
    commit: change => commit(latest => ({ cast: change(latest.cast) })),
  }), [cast, level, duration, commit]);
  return <RulesEditContext value={edit}><UseRulesFields /></RulesEditContext>;
};
