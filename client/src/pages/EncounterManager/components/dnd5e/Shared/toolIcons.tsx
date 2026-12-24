import type { ReactNode } from "react";

// The encounter tools' marks that the icon sets do not have. One tool keeps one mark wherever it stands.
function Mark({ children }: { children: ReactNode }) {
  return <svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}

export const EffectsIcon = () => <Mark><path d="M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3Z" /></Mark>;
/** The mark of a reaction that was used. */
export const ReactionIcon = () => <Mark><path d="M12 3 21 12 12 21 3 12ZM4 20 20 4" /></Mark>;
export const ScheduleIcon = () => <Mark><path d="M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18M7 14h3m-3 3h7" /></Mark>;
export const NotesIcon = () => <Mark><path d="M4 3h16v13l-5 5H4zM8 8h8m-8 4h6m1 9v-5h5" /></Mark>;
export const GraveIcon = () => <Mark><path d="M5 19V9a7 7 0 0 1 14 0v10M2 20h20M9 10h6m-3-3v7" /></Mark>;
