import React from "react";
import type { VocabularyTerm } from "shared/DTO/dnd5eLibrary/types.js";
import { ConditionIcon } from "src/components/CombatEffects/ConditionIcon.js";
import { conditionCode, CONDITION_REMINDERS } from "src/components/CombatEffects/conditionIcons.js";
import type { ResolvedRule } from "../../hooks/useRuleResolver.js";
import { ReferencePreview } from "./ReferencePreview.js";
import { RulePreview } from "./RuleLink.js";

type ConditionTerm = Pick<VocabularyTerm, "code" | "label" | "builtIn">;

/** A condition mention with the printed rule, or a short reminder where none is stored (see ReferencePreview). */
export const ConditionLink: React.FC<{ term: ConditionTerm; children: React.ReactNode } & Partial<ResolvedRule>> = ({ term, children, rule, failure }) => {
  const code = term.builtIn ? conditionCode(term.code) : undefined;
  return (
    <ReferencePreview
      inText
      label={term.label}
      closeLabel="Close condition preview"
      prefetch={() => undefined}
      preview={(
        <RulePreview
          heading={<>{code && <ConditionIcon code={code} size={40} decorative />}{term.label}</>}
          subtitle={term.builtIn || rule ? "Condition" : "Custom condition"}
          rule={rule}
          reminder={code && CONDITION_REMINDERS[code]}
          failure={failure}
        />
      )}
    >
      {children}
    </ReferencePreview>
  );
};
