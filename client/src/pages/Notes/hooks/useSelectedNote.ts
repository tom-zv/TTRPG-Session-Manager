import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

function withNote(params: URLSearchParams, path: string): URLSearchParams {
  const next = new URLSearchParams(params);
  next.set("note", path);
  return next;
}

const confirmDiscard = () => confirm("Discard your unsaved changes to this note?");

/** The open note. While `hasUnsavedChanges`, moving to another note asks first. */
export function useSelectedNote(hasUnsavedChanges = false) {
  const isActive = useLocation().pathname === "/notes";
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPath = isActive ? searchParams.get("note") || null : null;
  const [selectedPath, setSelectedPath] = useState(urlPath);
  const [previousUrlPath, setPreviousUrlPath] = useState(urlPath);

  // An address change that is not a pick here (Back, a link) waits while it would drop a draft.
  const heldPath =
    hasUnsavedChanges && urlPath !== previousUrlPath && urlPath !== selectedPath ? urlPath : null;

  // Adopt a changed URL before rendering the note. A local selection can lead the URL update.
  if (isActive && heldPath === null && urlPath !== previousUrlPath) {
    setPreviousUrlPath(urlPath);
    if (urlPath !== null) setSelectedPath(urlPath);
  }

  useEffect(() => {
    if (isActive && urlPath === null && selectedPath !== null) {
      setSearchParams(params => withNote(params, selectedPath), { replace: true });
    }
  }, [isActive, urlPath, selectedPath, setSearchParams]);

  useEffect(() => {
    if (heldPath === null || selectedPath === null) return;
    // The GM's answer is outside input, which only an effect can ask for here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (confirmDiscard()) setSelectedPath(heldPath);
    else setSearchParams(params => withNote(params, selectedPath), { replace: true });
  }, [heldPath, selectedPath, setSearchParams]);

  const select = (path: string) => {
    if (!isActive) return;
    if (hasUnsavedChanges && path !== selectedPath && !confirmDiscard()) return;
    setSelectedPath(path);
    if (path !== urlPath) setSearchParams(params => withNote(params, path));
  };

  return { selectedPath, select };
}
