import type { ComponentPropsWithRef, ReactNode } from "react";
import { Link, type LinkProps } from "react-router";
import styles from "./Button.module.css";

type Variant = "primary" | "accent" | "secondary" | "quiet" | "danger";
type Size = "normal" | "large";

const cls = (variant: Variant, size: Size, extra?: string) =>
  [styles.button, styles[variant], size === "large" ? styles.large : "", extra ?? ""].filter(Boolean).join(" ");

export function Button({
  variant = "primary",
  size = "normal",
  className,
  type = "button",
  ...rest
}: ComponentPropsWithRef<"button"> & { variant?: Variant; size?: Size }) {
  return <button type={type} className={cls(variant, size, className)} {...rest} />;
}

export function ButtonLink({
  variant = "primary",
  size = "normal",
  className,
  children,
  ...rest
}: LinkProps & { variant?: Variant; size?: Size; children: ReactNode }) {
  return (
    <Link className={cls(variant, size, className)} {...rest}>
      {children}
    </Link>
  );
}
