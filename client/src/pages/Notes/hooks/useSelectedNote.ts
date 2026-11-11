import { useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

function withNote(params: URLSearchParams, path: string): URLSearchParams {
  const next = new URLSearchParams(params);
  next.set("note", path);
  return next;
}

export function useSelectedNote() {
  const isActive = useLocation().pathname === "/notes";
  const [searchParams, setSearchParams] = useSearchParams();
  const urlPath = isActive ? searchParams.get("note") || null : null;
  const [selectedPath, setSelectedPath] = useState(urlPath);
  const [previousUrlPath, setPreviousUrlPath] = useState(urlPath);

  // Adopt a changed URL before rendering the note. A local selection can lead the URL update.
  if (isActive && urlPath !== previousUrlPath) {
    setPreviousUrlPath(urlPath);
    if (urlPath !== null) setSelectedPath(urlPath);
  }

  useEffect(() => {
    if (isActive && urlPath === null && selectedPath !== null) {
      setSearchParams(params => withNote(params, selectedPath), { replace: true });
    }
  }, [isActive, urlPath, selectedPath, setSearchParams]);

  const select = (path: string) => {
    if (!isActive) return;
    setSelectedPath(path);
    if (path !== urlPath) setSearchParams(params => withNote(params, path));
  };

  return { selectedPath, select };
}
