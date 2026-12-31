import type { IssuePlacement } from "../../../sheetEditor/issues.js";
import { isFilledRow, ROW_LISTS, type OptionDraft, type OptionModes } from "./optionDraft.js";
import { referenceKeys } from "./optionFields.js";

/** The option's own path: metadata fields sit at the draft's top level. */
const ownPath = (path: string) => path.replace(/^metadata\.(?=.)/, "");

/**
 * The editor id of a validator path. Entries are named by their key, so `choices.1.label` is
 * `choices[skills].label`. A row's index in the body skips the blank rows the body leaves out.
 */
export function issueFieldId(path: string, draft: OptionDraft, modes: OptionModes): string | null {
  const own = ownPath(path);
  if (own === "") return null;
  if (own === "description") return modes.sections.length > 0 ? `sections[${modes.sections[0]}].text` : "sections";
  const match = /^(\w+)\.(\d+)(.*)$/.exec(own);
  if (!match) return own;
  const [, list, position, rest] = match;
  const index = Number(position);
  const rows = ROW_LISTS.find(entry => entry === list);
  const key = rows ? modes[rows].filter((_, at) => {
    const row = draft[rows]?.[at];
    return row !== undefined && isFilledRow(row);
  })[index]
    : list === "choices" ? draft.choices[index]?.key
    : list === "resources" ? draft.resources?.[index]?.key
    : list === "uses" ? draft.uses?.[index]?.key
    : list === "references" ? referenceKeys(draft.references)[index]
    : undefined;
  return key === undefined ? own : `${list}[${key}]${rest}`;
}

/** The id, then each shorter one around it: the closest control that exists takes the focus. */
export function enclosingIds(id: string): string[] {
  const shorter = id.replace(/(\.[^.[\]]*|\[[^\]]*\])$/, "");
  return shorter && shorter !== id ? [id, ...enclosingIds(shorter)] : [id];
}

const words = (segment: string) => {
  const text = segment.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const ISSUE_PLACEMENT: IssuePlacement<OptionDraft> = {
  // The path itself: a jump finds the field in the draft shown then.
  issueTargetId: path => path || null,
  describePath: (path, draft) => {
    const own = ownPath(path);
    if (own === "") return "Option";
    if (own === "description") return "Text";
    const [list, position] = own.split(".");
    const index = Number(position);
    if (list === "featureDice" && Number.isInteger(index)) return `Feature dice, level ${index + 1}`;
    const name = list === "choices" ? draft.choices[index]?.label : list === "resources" ? draft.resources?.[index]?.label : list === "uses" ? draft.uses?.[index]?.name : undefined;
    if (name) return `${list === "choices" ? "Choice" : list === "uses" ? "Use" : "Resource"} ${name}`;
    return ROW_LISTS.some(entry => entry === list) && Number.isInteger(index) ? `${words(list)} ${index + 1}` : words(list);
  },
};
