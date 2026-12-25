import { useEffect, useRef, useState } from "react";
import { AuthImage } from "./NoteMarkdown/AuthImage.js";
import { assetUrl } from "./NoteMarkdown/noteUrls.js";
import styles from "./Thumbnail.module.css";

/** Loads its picture once it comes near the visible part of the list. */
export function Thumbnail({ path }: { path: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [isNear, setIsNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setIsNear(true);
      observer.disconnect();
    }, { rootMargin: "100px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  // The row's label names it.
  return <span ref={ref} className={styles.thumbnail} aria-hidden="true">{isNear && <AuthImage src={assetUrl(path)} />}</span>;
}
