import { createElement, useId, type ReactNode } from "react";
import { compactIcons, detailedIcons, CONDITION_REMINDERS, type ConditionCode } from "./conditionIcons.js";
import { ivoryIcons, type IvoryNode } from "./ivoryIcons.js";
import styles from "./ConditionIcon.module.css";

type Props = {
  code: ConditionCode;
  size?: number;
  decorative?: boolean;
  /** `ivory` is the roster's single-tone silhouette set. The default keeps the coloured art other screens use. */
  tone?: "colour" | "ivory";
};

function draw(node: IvoryNode, id: string, key: number): ReactNode {
  const attrs = Object.fromEntries(Object.entries(node.attrs ?? {}).map(([name, value]) => [name, value.replace("MASK", id)]));
  return createElement(node.tag, { key, ...attrs }, node.children?.map((child, index) => draw(child, id, index)));
}

export function ConditionIcon({ code, size = 20, decorative = false, tone = "colour" }: Props) {
  const id = useId();
  const ivory = tone === "ivory";
  const detail = !ivory && size >= 32 ? detailedIcons[code] : undefined;
  const shapes = ivory ? [] : (detail ?? compactIcons[code]).shapes;
  return (
    <svg
      className={`${styles.icon}${ivory ? ` ${styles.ivory}` : ""}`}
      width={size}
      height={size}
      viewBox={ivory ? "0 0 64 64" : detail ? "0 0 96 96" : "0 0 20 20"}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : code[0].toUpperCase() + code.slice(1)}
      aria-description={decorative ? undefined : CONDITION_REMINDERS[code]}
    >
      {ivory && <g fill="currentColor">{ivoryIcons[code].map((node, index) => draw(node, id, index))}</g>}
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
