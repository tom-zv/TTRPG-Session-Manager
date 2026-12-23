import { useId } from "react";
import styles from "./CreateEncounterForm.module.css";

/** Study 06's night sky over a keep. Decorative, and cropped rather than stretched. */
export function CreationArt() {
  const sky = useId(), fir = useId();
  const tree = `#${fir}`;
  return (
    <svg className={styles.art} viewBox="0 0 330 110" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={sky} x2="0" y2="1">
          <stop stopColor="#233c58" /><stop offset=".64" stopColor="#8c969e" /><stop offset="1" stopColor="#bbaa94" />
        </linearGradient>
        <path id={fir} d="M0 0-4 12-2 11-7 20-4 19-10 30H10L4 19 7 20 2 11 4 12Z" />
      </defs>
      <path fill={`url(#${sky})`} d="M0 0h330v110H0z" />
      <circle cx="238" cy="38" r="17" fill="#f8deb1" />
      <path fill="#d8d2c3" opacity=".55" d="M93 34h84l-30 2ZM218 45h69l-58 2ZM129 24h81l-41-2Z" />
      <path fill="#43566b" d="M0 65 82 50 100 39 121 52 167 26 197 49 212 44 228 55 260 32 280 47 315 22 330 28V90H0Z" />
      <path fill="#304359" d="M0 65 85 36 137 65 162 53 209 72 277 50 307 38 330 42v52H0Z" />
      <path fill="#263747" d="M0 83q88-62 167-14l41 35H0ZM239 86l50-28 41-8v60h-80z" />
      <path fill="#677888" d="M146 86h145l-26 24H152Z" />
      <path fill="#bfb7ab" d="M207 91h36l-31 1zm9 4h27l-12 1zm-7 5h45l-22 2zm19 6h11l-6 1z" />
      <g fill="#182737">
        <path d="M140 65h161v29h-16c0-24-30-24-30 0h-10c0-32-45-32-45 0h-9c0-23-30-23-30 0h-21zM140 61h161v2H140z" />
        <path d="M258 64V39h-3l12-19 12 19h-4v25ZM267 21V10h10l-4 3 4 2h-9v6Z" />
        <path d="M163 61v-6h3v6m8 0v-5h3v5m109 0v-5h3v5" />
        <use href={tree} x="142" y="41" /><use href={tree} x="299" y="35" /><use href={tree} x="309" y="42" /><use href={tree} x="312" y="24" />
        <path d="M0 105 96 56 150 66 197 104l18 6H0Zm240 5 25-8 18-17 30-8 17-20v53Z" />
      </g>
      <path fill="#f2c68f" d="M262 44h3v6h-3zm7 0h3v6h-3z" />
      <path stroke="#162535" strokeWidth="1.3" fill="none" d="M184 15q4-1 6 3 2-4 6-4M200 21q3-1 5 2 1-3 5-3M211 13q2-1 4 2 1-3 4-3" />
    </svg>
  );
}
