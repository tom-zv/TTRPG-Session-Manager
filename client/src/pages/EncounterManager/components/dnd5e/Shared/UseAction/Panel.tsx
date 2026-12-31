import { createContext, useContext, type ReactNode } from "react";
import { FiX } from "react-icons/fi";
import { Button } from "src/components/Button/Button.js";
import s from "./UseAction.module.css";

/** The drawer around it has a close button of its own, which sets the work aside. */
export const InDrawer = createContext(false);

/** The frame every state of a use is shown in. */
export function Panel({ title = "Use a spell or ability", above, close, aside, footer, children }: {
  title?: string; above?: string; close?: () => void; aside?: ReactNode; footer?: ReactNode; children: ReactNode;
}) {
  return <section className={s.surface} aria-label={title}>
    <header className={s.head}>
      <div className={s.identity}>{above && <span>{above}</span>}<h2>{title}</h2></div>
      {useContext(InDrawer) ? close && <Button variant="ghost" size="sm" onClick={close}>Cancel</Button>
        : <>{aside}{close && <Button variant="ghost" iconOnly aria-label="Close action" icon={<FiX />} onClick={close} />}</>}
    </header>
    <div className={s.scroll}>{children}</div>
    {footer && <footer className={s.foot}>{footer}</footer>}
  </section>;
}
