import { type ComponentProps, useId } from "react";

export const CONTROL =
  "h-9 rounded-md border border-line bg-white px-2.5 text-ink-900 placeholder:text-ink-500 disabled:opacity-60";

export interface FieldProps extends ComponentProps<"input"> {
  label: string;
  error?: string | undefined;
}

export function Field({ label, error, className = "", ...props }: FieldProps) {
  const id = useId();
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="font-medium text-ink-700">{label}</label>
      <input
        id={id}
        className={`${CONTROL} w-full`}
        aria-invalid={error !== undefined}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        {...props}
      />
      {error !== undefined && <p id={`${id}-error`} className="text-danger-600">{error}</p>}
    </div>
  );
}
