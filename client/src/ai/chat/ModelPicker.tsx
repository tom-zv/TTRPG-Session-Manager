import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { LuCheck, LuChevronDown, LuRefreshCw, LuStar } from "react-icons/lu";
import { Button } from "src/components/Button/Button.js";
import { Popover } from "src/components/Popover/Popover.js";
import { EffortGlyph, isNamedEffort, ProviderIcon } from "./icons.js";
import type { AiModel, AiModelOption, AiModelRef, AiOptionValue } from "shared/domain/ai/chat.js";
import type { AiProviderDTO } from "shared/DTO/ai/chats.js";
import styles from "./ModelPicker.module.css";

const FAVORITES = "*";
const isSame = (a: AiModelRef, b: AiModelRef) => a.providerId === b.providerId && a.modelId === b.modelId;

export const findModel = (providers: AiProviderDTO[], ref: Partial<AiModelRef>) =>
  providers.find(provider => provider.id === ref.providerId)?.models.find(model => model.id === ref.modelId);

/** What the picker shows and changes: the model of the shown chat and its options. */
export interface Selection {
  providerId: string;
  /** Undefined while nothing was chosen and the agent has not said which model it uses. */
  modelId: string | undefined;
  options: Record<string, AiOptionValue>;
  /** The agent's own name for what answered, when its id is not known. */
  name: string | undefined;
}

interface ModelPickerProps {
  selection: Selection;
  providers: AiProviderDTO[];
  favorites: AiModelRef[];
  /** Another agent was chosen and waits for the next message; `hasMessages` when there is a conversation to take along. */
  waiting: { hasMessages: boolean } | null;
  /** The model of a running answer cannot change. */
  disabled: boolean;
  isRefreshing: boolean;
  /** Why the last refresh failed. */
  problem: string | undefined;
  onChooseModel: (ref: AiModelRef) => void;
  onChooseOption: (optionId: string, value: AiOptionValue) => void;
  onToggleFavorite: (ref: AiModelRef) => void;
  onRefresh: (providerId: string) => void;
}

/** Provider, model and effort behind one button. */
export const ModelPicker = (props: ModelPickerProps) => {
  const { selection, providers, disabled, waiting } = props;
  const [isOpen, setIsOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (isOpen && disabled) setIsOpen(false);
  const provider = providers.find(({ id: known }) => known === selection.providerId);
  const model = findModel(providers, selection);
  const effort = model?.options.find(option => option.kind === "effort");
  const level = effort && effort.kind !== "switch" ? String(selection.options[effort.id] ?? effort.defaultId) : null;
  const levelName = effort && effort.kind !== "switch" ? effort.choices.find(choice => choice.id === level)?.label : undefined;
  const modelName = model?.name ?? selection.name;
  const label = [provider?.name, modelName, levelName].filter(Boolean).join(" · ");
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        data-switch={waiting !== null || undefined}
        data-model-picker=""
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? id : undefined}
        aria-label={`Model: ${label}`}
        title={disabled ? "The model can be changed when the answer is over" : waiting ? `${label}. Starts with your next message` : label}
        disabled={disabled}
        onClick={() => setIsOpen(open => !open)}
      >
        <ProviderIcon providerId={selection.providerId} />
        <span className={styles.triggerName}>{modelName ?? provider?.name ?? "Model"}</span>
        {effort && level && <EffortGlyph option={effort} value={level} />}
        <LuChevronDown aria-hidden="true" />
      </button>
      {isOpen && (
        <Popover id={id} label="Model" anchorRef={trigger} align="end" className={styles.popover} onClose={() => setIsOpen(false)}>
          <Choices {...props} />
        </Popover>
      )}
    </>
  );
};

type Row = AiModelRef & { model: AiModel; provider: AiProviderDTO; isFavorite: boolean };

const Choices = ({ selection, providers, favorites, waiting, isRefreshing, problem, onChooseModel, onChooseOption, onToggleFavorite, onRefresh }: ModelPickerProps) => {
  const [rail, setRail] = useState(favorites.length > 0 ? FAVORITES : selection.providerId);
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => { search.current?.focus({ preventScroll: true }); }, []);

  const wanted = query.trim().toLowerCase();
  const shownProvider = rail === FAVORITES || wanted ? undefined : providers.find(provider => provider.id === rail);
  const rows = providers
    .flatMap<Row>(provider => provider.problem ? [] : provider.models.map(model => {
      const ref = { providerId: provider.id, modelId: model.id };
      return { ...ref, model, provider, isFavorite: favorites.some(favorite => isSame(favorite, ref)) };
    }))
    .filter(row => wanted ? `${row.model.name} ${row.provider.name}`.toLowerCase().includes(wanted) : rail === FAVORITES ? row.isFavorite : row.providerId === rail);
  const at = Math.min(marked, Math.max(0, rows.length - 1));
  const model = findModel(providers, selection);
  const to = providers.find(provider => provider.id === selection.providerId);

  const focusSide = () => {
    const target = side.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? side.current?.querySelector<HTMLElement>("button");
    target?.focus();
  };
  const pick = (row: Row) => {
    onChooseModel({ providerId: row.providerId, modelId: row.modelId });
    // The effort is usually chosen next.
    requestAnimationFrame(focusSide);
  };
  const mark = (next: number) => {
    const index = (next + rows.length) % rows.length;
    setMarked(index);
    list.current?.querySelector(`[data-row="${index}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const { key, currentTarget: input } = event;
    if ((key === "ArrowDown" || key === "ArrowUp") && rows.length > 0) mark(at + (key === "ArrowDown" ? 1 : -1));
    else if (key === "Enter" && rows[at]) pick(rows[at]);
    else if (key === "ArrowRight" && input.selectionStart === input.value.length) focusSide();
    else return;
    event.preventDefault();
  };
  const onSideKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") search.current?.focus();
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
      const index = buttons.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1);
      buttons[(index + buttons.length) % buttons.length]?.focus();
    } else return;
    event.preventDefault();
  };
  const show = (next: string) => {
    setRail(next);
    setQuery("");
    setMarked(0);
    search.current?.focus();
  };

  let group: string | undefined;
  return (
    <>
      <div className={styles.columns}>
        <div className={styles.rail} role="group" aria-label="Providers">
          <button type="button" className={styles.railItem} aria-pressed={rail === FAVORITES} aria-label="Favourites" title="Favourites" onClick={() => show(FAVORITES)}>
            <LuStar aria-hidden="true" />
          </button>
          <span className={styles.rule} aria-hidden="true" />
          {providers.map(provider => {
            const name = provider.problem ? `${provider.name}: ${provider.problem.title}` : provider.name;
            return (
              <button key={provider.id} type="button" className={styles.railItem} data-off={provider.problem !== null || undefined} aria-pressed={rail === provider.id} aria-label={name} title={name} onClick={() => show(provider.id)}>
                <ProviderIcon providerId={provider.id} size={18} />
              </button>
            );
          })}
        </div>
        <div className={styles.models}>
          <div className={styles.searchRow}>
            <input
              ref={search}
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-models`}
              aria-activedescendant={rows[at] ? `${id}-${at}` : undefined}
              aria-label="Search models"
              placeholder="Search models"
              value={query}
              onChange={event => { setQuery(event.target.value); setMarked(0); }}
              onKeyDown={onSearchKey}
            />
            {shownProvider && (
              <button type="button" className={styles.refresh} data-busy={isRefreshing || undefined} aria-label={`Refresh ${shownProvider.name}`} title={`Refresh ${shownProvider.name}`} disabled={isRefreshing} onClick={() => onRefresh(shownProvider.id)}>
                <LuRefreshCw aria-hidden="true" />
              </button>
            )}
          </div>
          {problem && <p className={styles.none} role="alert">{problem}</p>}
          {shownProvider?.problem ? (
            <div className={styles.none}>
              <p>{shownProvider.problem.message}{shownProvider.problem.command && " On the PC, run:"}</p>
              {shownProvider.problem.command && <code>{shownProvider.problem.command}</code>}
              <Button size="sm" loading={isRefreshing} onClick={() => onRefresh(shownProvider.id)}>Check again</Button>
            </div>
          ) : rows.length === 0 ? (
            <p className={styles.none}>{wanted ? "No matching models" : rail === FAVORITES ? "No favourites yet. The star beside a model adds it." : "No models yet"}</p>
          ) : (
            <div ref={list} id={`${id}-models`} className={styles.list} role="listbox" aria-label="Models">
              {rows.map((row, index) => {
                const heading = shownProvider && row.model.group !== group ? row.model.group : undefined;
                group = row.model.group;
                const isActive = selection.modelId !== undefined && isSame(row, { providerId: selection.providerId, modelId: selection.modelId });
                return (
                  <div key={`${row.providerId} ${row.modelId}`} className={styles.entry}>
                    {heading && <div className={styles.heading}>{heading}</div>}
                    <div className={styles.model} data-row={index} data-marked={index === at || undefined} data-active={isActive || undefined} onPointerMove={() => setMarked(index)}>
                      <div id={`${id}-${index}`} role="option" aria-selected={isActive} className={styles.modelName} title={row.model.description ?? row.model.name} onClick={() => pick(row)}>
                        {!shownProvider && <ProviderIcon providerId={row.providerId} size={13} />}
                        <span>{row.model.name}</span>
                        {isActive && <LuCheck aria-hidden="true" />}
                      </div>
                      <button type="button" className={styles.star} aria-pressed={row.isFavorite} aria-label={`Favourite: ${row.model.name}`} title={row.isFavorite ? "Remove from favourites" : "Add to favourites"} onClick={() => onToggleFavorite({ providerId: row.providerId, modelId: row.modelId })}>
                        <LuStar aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div ref={side} className={styles.side} onKeyDown={onSideKey}>
          {model?.options.map(option => (
            <ModelOption key={option.id} option={option} value={selection.options[option.id]} onChange={value => onChooseOption(option.id, value)} />
          ))}
          {(!model || model.options.length === 0) && <p className={styles.none}>No settings for this model</p>}
        </div>
      </div>
      {waiting?.hasMessages && to && <p className={styles.note} role="status">Your next message goes to {to.name}. It gets this chat so far as text.</p>}
    </>
  );
};

const ModelOption = ({ option, value, onChange }: { option: AiModelOption; value: string | boolean | undefined; onChange: (value: string | boolean) => void }) => {
  if (option.kind === "switch") {
    return (
      <button type="button" role="switch" aria-checked={value === true} className={styles.choice} title={option.description} onClick={() => onChange(value !== true)}>
        <span className={styles.choiceName}>{option.label}</span>
        <span className={styles.toggle} aria-hidden="true" />
      </button>
    );
  }
  const chosen = value ?? option.defaultId;
  return (
    <div role="radiogroup" aria-label={option.label}>
      <div className={styles.heading}>{option.label}</div>
      {option.choices.map(choice => (
        <button key={choice.id} type="button" role="radio" aria-checked={choice.id === chosen} className={styles.choice} title={choice.description} onClick={() => onChange(choice.id)}>
          {option.kind === "effort" && <span className={styles.bars}>{!isNamedEffort(choice.id) && <EffortGlyph option={option} value={choice.id} />}</span>}
          <span className={styles.choiceName}>{choice.label}</span>
          {choice.id === option.defaultId && <span className={styles.default}>default</span>}
          {choice.id === chosen && <LuCheck aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
};
