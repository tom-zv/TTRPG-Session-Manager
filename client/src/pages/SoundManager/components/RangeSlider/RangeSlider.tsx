import React from 'react';
import styles from './RangeSlider.module.css';

type NativeRangeProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'min' | 'max' | 'aria-label'
>;

interface RangeSliderProps extends NativeRangeProps {
  value: number;
  min?: number;
  max?: number;
  /** Every slider names what it controls, for example "Lake 02 volume". */
  'aria-label': string;
  /** `hover` shows the thumb on hover, drag and keyboard focus; `always` keeps it visible. */
  thumb?: 'hover' | 'always';
}

/**
 * The Sound Manager's slider: a native range input with a slim rail filled up to the value.
 * Colours come from `--range-fill` and `--range-rail`, which a parent may set (a deck sets the
 * fill to its audio type colour).
 */
export const RangeSlider: React.FC<RangeSliderProps> = ({
  value,
  min = 0,
  max = 1,
  step = 0.01,
  thumb = 'hover',
  className,
  style,
  ...inputProps
}) => {
  const span = max - min;
  const fraction = span > 0 ? Math.min(Math.max((value - min) / span, 0), 1) : 0;

  return (
    <input
      {...inputProps}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      data-thumb={thumb}
      className={[styles.range, className].filter(Boolean).join(' ')}
      style={{ ...style, '--range-progress': `${fraction * 100}%` } as React.CSSProperties}
    />
  );
};
