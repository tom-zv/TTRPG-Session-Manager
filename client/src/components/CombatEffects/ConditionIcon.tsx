import { useId } from "react";
import { compactIcons, detailedIcons, CONDITION_REMINDERS, type ConditionCode } from "./conditionIcons.js";
import styles from "./ConditionIcon.module.css";

type Props = { code: ConditionCode; size?: number; decorative?: boolean };

export function ConditionIcon({ code, size = 20, decorative = false }: Props) {
  const id = useId();
  const detail = size >= 32 ? detailedIcons[code] : undefined;
  const { shapes } = detail ?? compactIcons[code];
  return (
    <svg
      className={styles.icon}
      width={size}
      height={size}
      viewBox={detail ? "0 0 96 96" : "0 0 20 20"}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : code[0].toUpperCase() + code.slice(1)}
      aria-description={decorative ? undefined : CONDITION_REMINDERS[code]}
    >
      {detail && (
        <defs>
          <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="21" y1="10" x2="65" y2="88">
            <stop stopColor={detail.colors[0]} />
            <stop offset=".34" stopColor={detail.colors[1]} />
            <stop offset="1" stopColor={detail.colors[2]} />
          </linearGradient>
        </defs>
      )}
      {shapes.map(({ fill, ...shape }, index) => {
        const paint = fill === "gradient" ? `url(#${id})` : fill;
        return "d" in shape
          ? <path key={index} {...shape} fill={paint} />
          : <circle key={index} {...shape} fill={paint} />;
      })}
    </svg>
  );
}
