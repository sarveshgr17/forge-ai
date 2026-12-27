import { ChevronDown, Search } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef, type ReactNode, useId } from "react";
import { cn } from "../../lib/cn.ts";

const CONTROL =
  "h-10 w-full rounded-xl border border-line bg-surface px-3.5 text-sm text-fg outline-none transition-[border-color,box-shadow] placeholder:text-fg-4 hover:border-line-strong focus:border-accent focus:ring-4 focus:ring-accent/15 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger";

export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<"input">>(function Input(
  { className, ...props },
  ref,
) {
  return <input ref={ref} className={cn(CONTROL, className)} {...props} />;
});

export interface FieldProps extends ComponentPropsWithoutRef<"input"> {
  label: string;
  /** For assistive technology only, where the placeholder says enough. */
  isLabelHidden?: boolean;
  error?: string | undefined;
  /** For the input. `className` is for the whole field. */
  inputClassName?: string;
  /** Lies on top of the end of the input. */
  end?: ReactNode;
}

export function Field({ label, isLabelHidden = false, error, className, inputClassName, end, ...props }: FieldProps) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className={isLabelHidden ? "sr-only" : "mb-1.5 block text-sm font-medium text-fg-heading"}>
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          className={inputClassName}
          aria-invalid={error !== undefined}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
          {...props}
        />
        {end}
      </div>
      {error !== undefined && <p id={`${id}-error`} className="mt-1.5 text-sm text-danger-fg">{error}</p>}
    </div>
  );
}

/** A native select, which works with every keyboard, phone and screen reader. */
export function Select({ className, ...props }: ComponentPropsWithoutRef<"select">) {
  return (
    <span className="relative inline-block shrink-0">
      <select className={cn(CONTROL, "appearance-none rounded-full pr-8", className)} {...props} />
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 text-fg-4" />
    </span>
  );
}

export function SearchField({
  label,
  value,
  onChange,
  className,
  inputClassName,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
  inputClassName?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-fg-4" />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => { onChange(event.target.value); }}
        className={cn("h-9 rounded-full pr-3 pl-9", inputClassName)}
      />
    </div>
  );
}
