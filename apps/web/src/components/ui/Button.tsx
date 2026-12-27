import { cva, type VariantProps } from "class-variance-authority";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { cn } from "../../lib/cn.ts";

/** For links too: `<Link className={buttonLook({ look: "outline" })}>`. */
export const buttonLook = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap outline-none select-none transition-[background-color,border-color,color,box-shadow,opacity,scale] duration-150 focus-visible:ring-2 focus-visible:ring-accent/50 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0",
  {
    variants: {
      look: {
        primary: "bg-inverse text-fg-inverse shadow-button hover:bg-inverse/85",
        outline: "border border-line bg-surface text-fg-heading shadow-surface hover:border-line-strong hover:bg-well",
        quiet: "text-fg-2 hover:bg-fg/[0.06] hover:text-fg data-[state=open]:bg-fg/[0.06]",
        danger: "bg-danger text-white shadow-button hover:bg-danger/90",
      },
      size: {
        sm: "h-8 px-3.5 text-[13px]",
        md: "h-9 px-4 text-sm",
        lg: "h-11 px-6 text-[15px]",
        icon: "size-8",
        "icon-sm": "size-7",
      },
    },
    defaultVariants: { look: "outline", size: "md" },
  },
);

export interface ButtonProps extends ComponentPropsWithoutRef<"button">, VariantProps<typeof buttonLook> {}

/** Forwards its ref, which Radix needs to place menus and to return the focus. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { look, size, type = "button", className, ...props },
  ref,
) {
  return <button ref={ref} type={type} className={cn(buttonLook({ look, size }), className)} {...props} />;
});
