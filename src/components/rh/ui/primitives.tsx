"use client";

import { clsx } from "clsx";
import type { ButtonHTMLAttributes, ReactNode } from "react";

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  shortcut?: string;
};

export function RhButton({
  variant = "primary",
  shortcut,
  className,
  children,
  ...rest
}: BtnProps) {
  const base =
    variant === "primary"
      ? "rh-btn-primary"
      : variant === "secondary"
        ? "rh-btn-secondary"
        : variant === "danger"
          ? "rh-btn-danger"
          : "border-0 bg-transparent cursor-pointer";
  return (
    <button type="button" className={clsx(base, className)} {...rest}>
      {children}
      {shortcut ? (
        <span className="rh-mono text-[9.5px] opacity-50">{shortcut}</span>
      ) : null}
    </button>
  );
}

export function RhBadge({
  children,
  bg,
  fg,
  className,
}: {
  children: ReactNode;
  bg?: string;
  fg?: string;
  className?: string;
}) {
  return (
    <span
      className={clsx("rh-badge", className)}
      style={{ background: bg, color: fg }}
    >
      {children}
    </span>
  );
}

export function RhAvatar({
  initials,
  color,
  size = 28,
  radius,
  src,
}: {
  initials: string;
  color: string;
  size?: number;
  radius?: number;
  src?: string | null;
}) {
  const r = radius ?? (size <= 28 ? 8 : size <= 34 ? 9 : 10);
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={initials}
        className="shrink-0 object-cover"
        style={{
          width: size,
          height: size,
          borderRadius: r,
          background: color,
        }}
      />
    );
  }
  const hex = color.replace("#", "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  const n = full.length === 6 ? parseInt(full, 16) : NaN;
  const lum =
    Number.isFinite(n)
      ? (0.2126 * ((n >> 16) & 255) +
          0.7152 * ((n >> 8) & 255) +
          0.0722 * (n & 255)) /
        255
      : 0.5;

  return (
    <span
      className="rh-mono grid place-items-center font-bold shrink-0"
      style={{
        width: size,
        height: size,
        borderRadius: r,
        background: color,
        color: lum < 0.55 ? "#FFFFFF" : "#0A0A0A",
        fontSize: size <= 28 ? 10 : 11,
      }}
    >
      {initials}
    </span>
  );
}

export function RhCard({
  children,
  className,
  style,
  strong,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
  strong?: boolean;
}) {
  return (
    <div
      className={clsx("rh-card", className)}
      style={{
        borderColor: strong ? "var(--rh-border-strong)" : undefined,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

export function RhCardHead({
  title,
  right,
  badge,
}: {
  title: string;
  right?: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <div className="rh-card-head">
      <div className="text-[13.5px] font-semibold">{title}</div>
      {badge}
      <div className="flex-1" />
      {right}
    </div>
  );
}

export function RhMicro({
  children,
  className,
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <span className={clsx("rh-micro", className)} style={style}>
      {children}
    </span>
  );
}

export function RhSwitch({
  on,
  onToggle,
}: {
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      className="relative shrink-0 border-0 cursor-pointer"
      style={{
        width: 32,
        height: 18,
        borderRadius: 20,
        background: on ? "#0A0A0A" : "#CFCFCA",
        padding: 0,
      }}
    >
      <span
        className="absolute top-[2px] block rounded-full transition-all duration-160"
        style={{
          width: 14,
          height: 14,
          left: on ? 16 : 2,
          background: on ? "#FFFFFF" : "#73736C",
        }}
      />
    </button>
  );
}

export function RhPageHero({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 max-w-[640px]">
        <div
          className="text-[12.5px] font-medium"
          style={{ color: "var(--rh-text-muted)" }}
        >
          {eyebrow}
        </div>
        <h1
          className="m-0 mt-1.5 text-[22px] font-semibold leading-[1.15] tracking-[-0.03em] sm:text-[28px]"
          style={{ color: "var(--rh-text)" }}
        >
          {title}
        </h1>
        {subtitle ? (
          <p
            className="m-0 mt-2.5 text-[14px] leading-[1.5]"
            style={{ color: "var(--rh-text-secondary)" }}
          >
            {subtitle}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex flex-wrap gap-2.5">{actions}</div>
      ) : null}
    </div>
  );
}

export function RhRuleBanner({
  tag,
  tagBg = "#A16207",
  children,
  tint = "rgba(161,98,7,.08)",
  border = "rgba(161,98,7,.28)",
  action,
}: {
  tag: string;
  tagBg?: string;
  children: ReactNode;
  tint?: string;
  border?: string;
  action?: ReactNode;
}) {
  return (
    <div
      className="flex items-start gap-3 rounded-[13px] p-[15px]"
      style={{ background: tint, border: `1px solid ${border}` }}
    >
      <span
        className="rh-badge shrink-0"
        style={{ background: tagBg, color: "#FFFFFF" }}
      >
        {tag}
      </span>
      <div
        className="flex-1 text-[13.5px] leading-[1.5]"
        style={{ color: "var(--rh-text-body)" }}
      >
        {children}
      </div>
      {action}
    </div>
  );
}
