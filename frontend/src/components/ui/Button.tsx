import React, { useEffect, useRef } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

type StrictTextChild = string | number;

export interface ButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children: StrictTextChild;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

const FORBIDDEN_CLASS_TOKEN_RE =
  /^(?:icon|icon-.+|.+-icon|fa|fa-.+|bi|bi-.+|ri-.+|lucide|lucide-.+|heroicon-.+|material-icons|material-symbols(?:-outlined|-rounded|-sharp)?)$/i;

const FORBIDDEN_GLYPH_RE =
  /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}\p{Emoji_Presentation}\u2600-\u27BF\u{1F300}-\u{1FAFF}\uFE0E\uFE0F\u200D\u2300-\u23FF\u25A0-\u25FF\u2190-\u21FF]/u;

function sanitizeClassNames(rawClassName?: string): string {
  if (!rawClassName) {
    return "";
  }
  return rawClassName
    .split(/\s+/)
    .filter((token) => {
      if (!token) {
        return false;
      }
      if (FORBIDDEN_CLASS_TOKEN_RE.test(token)) {
        if (import.meta.env.DEV) {
          console.warn(`[Button] Stripped forbidden icon class token "${token}".`);
        }
        return false;
      }
      return true;
    })
    .join(" ");
}

function assertTextOnlyLabel(children: StrictTextChild): string {
  if (typeof children !== "string" && typeof children !== "number") {
    throw new Error("[Button] R4 violation: Button children must be plain string or number text.");
  }
  const text = String(children);
  if (import.meta.env.DEV) {
    if (text.trim().length === 0) {
      console.warn("[Button] R4 warning: Button label must not be empty.");
    }
    if (FORBIDDEN_GLYPH_RE.test(text)) {
      console.error(`[Button] R4 violation: Forbidden icon/symbol/emoji glyph in "${text}".`);
    }
  }
  return text;
}

export const Button: React.FC<ButtonProps> = ({
  children,
  variant = "primary",
  size = "md",
  fullWidth = false,
  type = "button",
  className,
  ...rest
}) => {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const labelText = assertTextOnlyLabel(children);
  const safeCustomClasses = sanitizeClassNames(className);

  useEffect(() => {
    if (!import.meta.env.DEV || !buttonRef.current) {
      return;
    }
    const el = buttonRef.current;
    const forbiddenChild = el.querySelector("svg, img, i, picture, canvas, video");
    if (forbiddenChild) {
      console.error("[Button] R4 violation: Forbidden media/icon element inside button.", forbiddenChild);
    }
  }, [labelText]);

  const classes = [
    "ui-btn",
    `ui-btn--${variant}`,
    `ui-btn--${size}`,
    fullWidth ? "ui-btn--full" : "",
    safeCustomClasses,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button ref={buttonRef} type={type} className={classes} {...rest}>
      {labelText}
    </button>
  );
};
