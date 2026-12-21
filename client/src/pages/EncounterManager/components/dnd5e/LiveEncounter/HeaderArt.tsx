import styles from "./LiveEncounterView.module.css";

/** The GM header's static skyline and shield. Decorative only: it carries no choice and no text. */
export function HeaderArt() {
  return (
    <svg className={styles.headerArt} viewBox="0 0 600 75" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="encounter-header-sky" x2="0" y2="1">
          <stop stopColor="#1a2433" />
          <stop offset="1" stopColor="#465e83" />
        </linearGradient>
      </defs>
      <path fill="url(#encounter-header-sky)" d="M0 0h600v75H0z" />
      <circle cx="312" cy="27" r="17" fill="#dfbf8b" />
      <path fill="#405674" opacity=".85" d="M0 58L78 42l21 7 50-21 56 23 34-21 33 9 25-16 23 13 36-9 25 12 44-27 34 11 17-5 124 20v45H0z" />
      <path fill="#5c7394" d="M0 49l79-10 58 15 74-17 25 4 49 15 42-12 20 4 30-8 51 13 48-16 124-15v65H0z" />
      <g fill="#151e2a">
        <path d="M0 75V48l117-2 62 10 63 8 46-9 29 5 37-6 38-7 24 5 42 6 64-21 78 10v28Z M348 62V34h-2v-5h3v2h3v-2h3v2h3v-2h3v5h-2v7h8V25h-2l8-17 8 17h-2v10h6V29h-1l6-12 6 12h-1v16l7 2v-9h-2v-5h3v2h3v-2h3v2h3v-2h2v5h-2v23z" />
        <path fill="#e2c18b" d="M373 10V1l12 3-12 3M372 29h2v5h-2zm17 3h2v5h-2zm-36 6h1v3h-1zM370 54v-7q3-6 6 0v6z" />
        <path d="M280 25q-4-4-8-3 4-3 8 0 3-5 9-4-6 2-9 7m-21-9q-3-3-7-3 3-2 7 1 1-4 6-4-4 2-6 6" />
      </g>
    </svg>
  );
}

export function HeaderShield() {
  return (
    <svg className={styles.headerShield} width="31" height="37" viewBox="0 0 36 42" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" focusable="false">
      <path d="M18 2 33 9v15L18 40 3 24V9Z M8 23h20M11 23V13h3v3h3v-5h3v5h3v-3h3v10M16 23v-3a2 2 0 014 0v3M12 27h12m-9 4h6" />
    </svg>
  );
}
