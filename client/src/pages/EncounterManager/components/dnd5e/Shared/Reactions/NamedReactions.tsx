import { createContext, useContext, useMemo, type ComponentProps } from "react";
import { flipSpend, isSpent, type SpendMark, type Spends } from "shared/domain/encounters/dnd5e/combat/turnSpends.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { usePcReactions, type ReactionBoard } from "../../../../api/dnd5e/encounters/query/useReactions.js";
import { shownInView } from "shared/domain/users/playViews.js";
import { usePlayView } from "src/api/query/usePlayViews.js";
import { ReactionMark } from "../DnD5eEntityRow/ReactionMark.js";
import { reactionRestriction } from "./reactionRestriction.js";
import { useReactionsLeft, wantReactions } from "./reactionDesk.js";

export type NamedReactionsBoard = ReactionBoard & {
  gm: boolean;
  effects?: EffectsState;
  /** Opens the reader of this combatant. Without it the preview only informs. */
  open?: (instanceId: number) => void;
  /** Whether that reader can be opened now. Absent: every one can. */
  canOpen?: (instanceId: number) => boolean;
  /** A target draft is open: nothing may be inspected from a row. */
  drafting: boolean;
  /** The board is kept behind another page. */
  away: boolean;
};

/** Present on a running board only. Without it every mark is the plain circle. */
export const NamedReactionsContext = createContext<NamedReactionsBoard | undefined>(undefined);

/** What was spent on the board behind these rows. */
export const SpendsContext = createContext<Spends | undefined>(undefined);

type Props = Omit<ComponentProps<typeof ReactionMark>, "named"> & {
  entity: DnD5eEntity;
  name: string;
  /** The viewer runs this combatant. */
  controls: boolean;
};

/**
 * The reaction mark of a row or tile. The GM and a character's controllers also see that it has named reactions
 * and which; everyone else gets the plain mark, with nothing that tells there is more.
 */
export function EntityReaction({ entity, name, controls, onMark, ...props }: Omit<Props, "restriction" | "used" | "onMark"> & { onMark?: (mark: SpendMark) => Promise<boolean> }) {
  const board = useContext(NamedReactionsContext);
  const spends = useContext(SpendsContext);
  const mark = { ...props, used: isSpent({ spends }, entity, "reaction"),
    onMark: onMark && (() => onMark(flipSpend({ spends }, entity, "reaction"))), restriction: reactionRestriction(board?.effects, entity.instanceId) };
  if (board && entity.role === "pc" && (board.gm || controls)) return <PcReactionMark board={board} entity={entity} name={name} {...mark} />;
  if (board?.gm && entity.role !== "pc") return <CreatureReactionMark board={board} entity={entity} name={name} {...mark} />;
  return <ReactionMark {...mark} />;
}

type NamedProps = Omit<Props, "controls"> & { board: NamedReactionsBoard };

const opener = ({ open, canOpen }: NamedReactionsBoard, id: number) => open && (canOpen?.(id) ?? true) ? () => {
  open(id);
  wantReactions(id);
} : undefined;

const NO_VIEW = {};

function PcReactionMark({ board, entity, name, ...mark }: NamedProps) {
  const { reactions, current } = usePcReactions(board, entity.templateId);
  const left = useReactionsLeft(entity.templateId);
  // The GM's own Play decides what comes first for them, as the player's does for the player.
  const view = usePlayView(entity.templateId)?.view ?? NO_VIEW;
  const named = reactions?.length ? {
    owner: name,
    place: "Play",
    reactions: [...reactions].sort((a, b) => Number(shownInView(view, b)) - Number(shownInView(view, a)))
      .map(({ key, name: title, costs }) => ({ key, name: title, cost: costs.join(" · "), left: current ? left?.get(key) : undefined })),
    open: opener(board, entity.instanceId),
    closed: board.drafting,
    away: board.away,
  } : undefined;
  return <ReactionMark named={named} {...mark} />;
}

function CreatureReactionMark({ board, entity, name, ...mark }: NamedProps) {
  const printed = useMemo(() => (entity.actions ?? []).filter(action => action.actionType === "reaction"), [entity.actions]);
  const named = printed.length ? {
    owner: name,
    place: "the stat block",
    reactions: printed.map((action, index) => ({ key: String(index), name: action.name, cost: "" })),
    open: opener(board, entity.instanceId),
    closed: board.drafting,
    away: board.away,
  } : undefined;
  return <ReactionMark named={named} {...mark} />;
}
