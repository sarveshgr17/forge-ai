import { ChevronDown } from "lucide-react";
import { Dropdown, DropdownContent, DropdownRadioGroup, DropdownRadioItem, DropdownTrigger } from "./Dropdown.tsx";

/** Picks one of a few options. */
export function MenuSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Readonly<Record<T, string>>;
  onChange: (value: T) => void;
}) {
  const values = Object.keys(options) as T[];
  return (
    <Dropdown>
      <DropdownTrigger
        aria-label={`${label}: ${options[value]}`}
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-sm text-fg-2 outline-none transition-colors hover:border-line-strong focus-visible:ring-2 focus-visible:ring-accent/50"
      >
        {options[value]}
        <ChevronDown className="size-3.5 text-fg-4" />
      </DropdownTrigger>
      <DropdownContent className="min-w-48">
        <DropdownRadioGroup
          value={value}
          onValueChange={(next) => {
            const chosen = values.find((one) => one === next);
            if (chosen !== undefined) onChange(chosen);
          }}
        >
          {values.map((one) => <DropdownRadioItem key={one} value={one}>{options[one]}</DropdownRadioItem>)}
        </DropdownRadioGroup>
      </DropdownContent>
    </Dropdown>
  );
}
