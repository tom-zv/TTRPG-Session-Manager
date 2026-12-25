import { LuMinus, LuPlus, LuX } from "react-icons/lu";
import { PiPlayFill, PiStopFill } from "react-icons/pi";
import { Button } from "src/components/Button/Button.js";
import type { useSoundPreview } from "../../services/AudioService/index.js";
import type { AudioFile } from "../../types/AudioItem.js";
import { RangeSlider } from "../RangeSlider/RangeSlider.js";
import { delayOf, formatSeconds, mixLength, nudged, type DraftLayer } from "./macroDraft.js";
import styles from "./MacroEditor.module.css";

const NUDGE_MS = 100;

export const MIX_KEY = "mix";
export const layerKey = (id: number) => `layer:${id}`;

interface MacroMixProps {
  layers: DraftLayer[];
  preview: ReturnType<typeof useSoundPreview>;
  onPreviewMix: () => void;
  onPreviewLayer: (layer: DraftLayer) => void;
  onChange: (file: AudioFile, change: Partial<Pick<DraftLayer, "delay" | "volume">>) => void;
  onRemove: (file: AudioFile) => void;
}

/** The sounds of the draft on one time scale, with each one's delay and volume. */
export function MacroMix({ layers, preview, onPreviewMix, onPreviewLayer, onChange, onRemove }: MacroMixProps) {
  const length = mixLength(layers);
  const scale = length || 1;
  const percent = (seconds: number) => `${(seconds / scale) * 100}%`;
  const playingMix = preview.playingKey === MIX_KEY;
  const invalid = layers.some((layer) => delayOf(layer) === null);

  return (
    <section className={styles.mix} aria-label="Mix">
      <header className={styles.mixHeader}>
        <h3>Mix</h3>
        <span className={styles.mixMeta}>
          {layers.length} {layers.length === 1 ? "sound" : "sounds"} · {formatSeconds(length)}
        </span>
        {preview.failedKey === MIX_KEY && <span className={styles.failed} role="alert">Could not play the mix.</span>}
        <Button
          size="sm"
          icon={playingMix ? <PiStopFill aria-hidden /> : <PiPlayFill aria-hidden />}
          disabled={layers.length === 0 || invalid}
          onClick={onPreviewMix}
        >
          {playingMix ? "Stop preview" : "Preview mix"}
        </Button>
      </header>

      {layers.length === 0 ? (
        <p className={styles.mixEmpty}>
          No sounds yet. Click a sound in the library, or highlight it and press Enter.
        </p>
      ) : (
        <>
          <div className={styles.ruler} aria-hidden="true">
            <span>0</span>
            <span>{formatSeconds(length / 2)}</span>
            <span>{formatSeconds(length)}</span>
          </div>
          <ul className={styles.layers}>
            {layers.map((layer) => {
              const { id, name, duration } = layer.file;
              const delay = delayOf(layer);
              const playing = preview.playingKey === layerKey(id);
              return (
                <li key={id} className={styles.layer} aria-label={name}>
                  <div className={styles.layerHead}>
                    <Button
                      size="sm"
                      variant="ghost"
                      iconOnly
                      aria-label={`${playing ? "Stop" : "Play only"} ${name}`}
                      title={playing ? "Stop" : "Play only this sound, without its delay"}
                      icon={playing ? <PiStopFill aria-hidden /> : <PiPlayFill aria-hidden />}
                      onClick={() => onPreviewLayer(layer)}
                    />
                    <span className={styles.layerName} title={name}>{name}</span>
                    {preview.failedKey === layerKey(id) && (
                      <span className={styles.failed} role="alert">Can't play</span>
                    )}
                    <span className={styles.mixMeta}>{formatSeconds(duration)}</span>
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      iconOnly
                      aria-label={`Remove ${name}`}
                      title="Remove from the mix"
                      icon={<LuX aria-hidden />}
                      onClick={() => onRemove(layer.file)}
                    />
                  </div>
                  <div className={styles.track} aria-hidden="true">
                    <span
                      className={styles.bar}
                      style={{ insetInlineStart: percent((delay ?? 0) / 1000), inlineSize: percent(duration) }}
                    />
                  </div>
                  <div className={styles.controls}>
                    <div className={styles.delay}>
                      <span aria-hidden="true">Delay</span>
                      <Button
                        size="sm"
                        iconOnly
                        aria-label={`Start ${name} ${NUDGE_MS} ms earlier`}
                        icon={<LuMinus aria-hidden />}
                        disabled={delay === 0}
                        onClick={(event) => {
                          const next = nudged(layer, -NUDGE_MS);
                          // At 0 this button is disabled, so the field takes the focus.
                          if (next === "0") event.currentTarget.parentElement?.querySelector("input")?.focus();
                          onChange(layer.file, { delay: next });
                        }}
                      />
                      <input
                        type="number"
                        min={0}
                        step={1}
                        inputMode="numeric"
                        aria-label={`Delay of ${name} in milliseconds`}
                        aria-invalid={delay === null || undefined}
                        value={layer.delay}
                        onChange={(event) => onChange(layer.file, { delay: event.target.value })}
                      />
                      <Button
                        size="sm"
                        iconOnly
                        aria-label={`Start ${name} ${NUDGE_MS} ms later`}
                        icon={<LuPlus aria-hidden />}
                        onClick={() => onChange(layer.file, { delay: nudged(layer, NUDGE_MS) })}
                      />
                      <span aria-hidden="true">ms</span>
                    </div>
                    <div className={styles.volume}>
                      <RangeSlider
                        thumb="always"
                        aria-label={`Volume of ${name}`}
                        value={layer.volume}
                        onChange={(event) => onChange(layer.file, { volume: Number(event.target.value) })}
                      />
                      <span className={styles.percent}>{Math.round(layer.volume * 100)}%</span>
                    </div>
                  </div>
                  {delay === null && <p className={styles.failed}>Enter whole milliseconds, 0 or more.</p>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
