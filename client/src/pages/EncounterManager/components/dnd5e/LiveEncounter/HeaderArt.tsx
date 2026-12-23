import { useId, type ReactNode } from "react";
import styles from "./LiveEncounterView.module.css";

/** A layer of the scene and its mirror image on both sides, so that no window is wider than the land. */
function Tile({ children }: { children: ReactNode }) {
  return <>
    <g transform="scale(-1 1)">{children}</g>
    <g transform="translate(9600 0) scale(-1 1)">{children}</g>
    {children}
  </>;
}

/** The header's static skyline. Decorative only: it carries no choice and no text.
 * The scene is far wider than any header, so its height alone sets the scale and the header only crops its sides.
 * The moon and castle sit in the middle, which is what a narrow gap shows; the far ridge dips so the moon stays whole. */
export function HeaderArt({ className }: { className?: string }) {
  // One per drawing: a hidden page can hold a second copy, and a paint server must be this one's own.
  const sky = useId();
  return (
    <span className={className ? `${styles.headerArt} ${className}` : styles.headerArt} aria-hidden="true">
      <span className={styles.headerScene}>
        <svg viewBox="0 0 4800 75" focusable="false">
          <defs>
            <linearGradient id={sky} x2="0" y2="1">
              <stop stopColor="#1a2433" />
              <stop offset="1" stopColor="#465e83" />
            </linearGradient>
          </defs>
          <Tile><path fill={`url(#${sky})`} d="M0 0h4800v75H0z" /></Tile>
          <circle cx="2355" cy="27" r="17" fill="#dfbf8b" />
          <Tile>
            <path fill="#405674" opacity=".85" d="M0 40 2 32 70 43 128 27 193 38 248 31 291 41 350 23 403 45 449 24 488 43 569 28 618 45 651 31 692 44 750 26 795 49 873 29 934 37 980 24 1026 48 1074 30 1122 45 1202 31 1264 41 1332 31 1390 48 1464 31 1520 40 1553 28 1622 45 1665 30 1730 40 1790 29 1861 45 1920 29 1962 46 2043 58 2121 42 2142 49 2192 28 2248 51 2282 30 2322 47 2355 50 2380 45 2399 27 2424 39 2468 12 2502 23 2519 18 2643 38 2705 45 2753 24 2827 37 2863 30 2897 44 2935 19 3020 47 3085 20 3140 41 3178 31 3257 37 3336 31 3408 46 3439 22 3473 50 3537 21 3608 43 3676 21 3755 47 3806 31 3843 43 3873 31 3938 37 3969 31 4009 36 4070 28 4115 47 4156 26 4189 39 4258 28 4315 50 4351 31 4388 40 4467 19 4546 38 4631 32 4703 44 4747 28 4800 44V75H0z" />
            <path fill="#5c7394" d="M0 52 39 41 92 46 147 36 214 54 251 36 333 50 364 35 400 55 437 34 516 49 579 42 610 47 677 43 757 48 830 35 884 49 927 37 997 54 1057 37 1088 49 1138 41 1196 50 1255 41 1294 52 1334 39 1416 48 1477 39 1514 50 1555 43 1633 50 1718 44 1765 54 1818 41 1866 49 1930 37 1991 47 2043 49 2122 39 2180 54 2254 37 2279 41 2328 56 2370 44 2390 48 2420 40 2471 53 2519 37 2643 22 2676 54 2750 44 2788 47 2846 35 2888 50 2927 35 2972 50 3033 39 3118 55 3171 37 3201 56 3254 35 3297 47 3370 42 3424 48 3507 42 3573 50 3622 38 3679 51 3740 41 3807 50 3877 43 3953 46 4007 39 4090 46 4140 35 4189 47 4258 41 4341 48 4382 36 4456 55 4536 42 4601 49 4660 38 4738 50 4800 37V75H0z" />
            <path fill="#151e2a" d="M0 61 26 51 108 61 147 48 187 54 267 49 340 54 393 49 451 54 487 49 553 55 605 48 638 54 681 49 746 56 788 44 850 60 914 42 950 57 1020 48 1093 57 1153 51 1222 59 1259 49 1322 55 1353 48 1389 60 1457 51 1499 60 1578 48 1609 58 1646 42 1727 59 1763 50 1831 59 1906 50 1949 57 1989 46 2043 48 2160 46 2222 56 2285 64 2331 55 2360 60 2397 54 2435 47 2459 52 2501 58 2565 37 2643 47 2725 54 2808 44 2849 62 2905 47 2943 59 2999 44 3032 62 3067 48 3123 55 3193 47 3262 59 3326 51 3398 53 3467 47 3541 60 3575 49 3641 58 3701 45 3758 61 3792 43 3841 59 3882 48 3919 62 3949 50 4027 62 4099 45 4151 54 4225 42 4310 60 4375 46 4407 60 4479 49 4523 54 4598 45 4653 59 4697 50 4775 56 4800 50V75H0z" />
          </Tile>
          <g transform="translate(2043 0)">
            <path fill="#151e2a" d="M348 62V34h-2v-5h3v2h3v-2h3v2h3v-2h3v5h-2v7h8V25h-2l8-17 8 17h-2v10h6V29h-1l6-12 6 12h-1v16l7 2v-9h-2v-5h3v2h3v-2h3v2h3v-2h2v5h-2v23z" />
            <path fill="#e2c18b" d="M373 10V1l12 3-12 3M372 29h2v5h-2zm17 3h2v5h-2zm-36 6h1v3h-1zM370 54v-7q3-6 6 0v6z" />
            <path fill="#151e2a" d="M280 25q-4-4-8-3 4-3 8 0 3-5 9-4-6 2-9 7m-21-9q-3-3-7-3 3-2 7 1 1-4 6-4-4 2-6 6" />
          </g>
        </svg>
      </span>
    </span>
  );
}

export function HeaderShield() {
  return (
    <svg className={styles.headerShield} width="31" height="37" viewBox="0 0 36 42" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" focusable="false">
      <path d="M18 2 33 9v15L18 40 3 24V9Z M8 23h20M11 23V13h3v3h3v-5h3v5h3v-3h3v10M16 23v-3a2 2 0 014 0v3M12 27h12m-9 4h6" />
    </svg>
  );
}
