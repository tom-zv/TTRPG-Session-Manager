import { useId, type ComponentProps, type ReactNode } from "react";
import styles from "./SheetPrimitives.module.css";

type SheetSectionProps = {
  title: ReactNode;
  as?: "h3" | "h4";
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
};

export function SheetSection({ title, as: Heading = "h3", aside, className, children }: SheetSectionProps) {
  const headingId = useId();
  return (
    <section className={className ? `${styles.section} ${className}` : styles.section} aria-labelledby={headingId}>
      <header className={styles.sectionHeader}>
        <Heading id={headingId} className={styles.sectionHeading}>{title}</Heading>
        {aside != null && <div className={styles.sectionAside}>{aside}</div>}
      </header>
      {children}
    </section>
  );
}

export function SheetCardRow({ className, type = "button", ...props }: ComponentProps<"button">) {
  return <button {...props} type={type} className={className ? `${styles.cardRow} ${className}` : styles.cardRow} />;
}
