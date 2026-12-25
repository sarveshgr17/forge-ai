import { type ComponentPropsWithoutRef, forwardRef } from "react";

const LOOKS = {
  primary: "bg-brand-600 text-white hover:bg-brand-700",
  secondary: "border border-line bg-white text-ink-900 hover:bg-brand-50",
  quiet: "text-ink-700 hover:bg-brand-50 hover:text-ink-900",
  danger: "bg-danger-600 text-white hover:brightness-90",
};

export interface ButtonProps extends ComponentPropsWithoutRef<"button"> {
  look?: keyof typeof LOOKS;
}

/** Forwards its ref, which Radix needs to place menus and to return the focus. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { look = "secondary", type = "button", className = "", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={`inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${LOOKS[look]} ${className}`}
      {...props}
    />
  );
});
