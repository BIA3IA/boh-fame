import type { ComponentPropsWithRef, ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Link, type LinkProps } from "react-router";
import { Icon } from "./Icon.tsx";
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

/** For what the router does not open: another site (in a new tab, with its icon) or a download. */
export function ButtonAnchor({
  variant = "primary",
  size = "normal",
  className,
  children,
  ...rest
}: ComponentPropsWithRef<"a"> & { variant?: Variant; size?: Size }) {
  return (
    <a className={cls(variant, size, className)} {...rest}>
      {children}
      {rest.target === "_blank" ? <Icon as={ExternalLink} size={16} /> : null}
    </a>
  );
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
