import React from "react";
import { Spinner } from "../Spinner/Spinner.js";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonSize = "sm" | "md" | "lg";

type BaseProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Drawn before the label. */
  icon?: React.ReactNode;
  /** Disables the button, marks it busy and swaps the icon for a spinner. */
  loading?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
};

/** An icon-only button has no visible text, so it must be named. */
type ButtonProps = BaseProps &
  ({ iconOnly: true; "aria-label": string } | { iconOnly?: false; "aria-label"?: string });

/** The app's button: the global .btn classes (styles/common.css) behind a typed variant and size. */
export const Button: React.FC<ButtonProps> = ({
  variant = "secondary",
  size = "md",
  icon,
  iconOnly = false,
  loading = false,
  disabled,
  className,
  type = "button",
  children,
  ...rest
}) => {
  const classes = [
    "btn",
    `btn-${variant}`,
    size !== "md" && `btn-${size}`,
    iconOnly && "btn-icon",
    className,
  ].filter(Boolean).join(" ");
  const lead = loading ? <Spinner size="sm" /> : icon;
  return (
    <button
      {...rest}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {lead}
      {!iconOnly && children}
    </button>
  );
};
