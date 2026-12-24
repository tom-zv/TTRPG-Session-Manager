import React, { useId } from "react";
import type { FieldSpec } from "./fieldSpec.js";
import { specParse } from "./fieldSpec.js";
import { InlineField } from "./InlineField.js";
import { SuggestionList } from "./PopoverForm.js";
import { useActiveSheetEdit } from "./SheetEditContext.js";

type SpecInlineEditorProps<Draft, Modes> = {
  spec: FieldSpec<Draft, Modes>;
  neighbour?: (direction: 1 | -1) => string | undefined;
  hint?: (text: string) => string;
};

/** A target's inline editor for one field spec: the spec reads, parses and commits it. */
export function SpecInlineEditor<Draft, Modes>({ spec, neighbour, hint }: SpecInlineEditorProps<Draft, Modes>): React.ReactElement {
  const edit = useActiveSheetEdit<Draft, Modes>();
  const listId = useId();
  return (
    <>
      {spec.suggestions && <SuggestionList id={listId} options={spec.suggestions} />}
      <InlineField
        label={spec.label}
        value={spec.read(edit.draft, edit.modes)}
        inputMode={spec.inputMode}
        list={spec.suggestions ? listId : undefined}
        neighbour={neighbour}
        hint={hint}
        parse={specParse(spec, edit)}
      />
    </>
  );
}
