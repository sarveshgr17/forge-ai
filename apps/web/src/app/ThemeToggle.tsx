import { type LucideIcon, Monitor, Moon, Sun } from "lucide-react";
import { Button } from "../components/ui/Button.tsx";
import {
  Dropdown,
  DropdownContent,
  DropdownRadioGroup,
  DropdownRadioItem,
  DropdownTrigger,
} from "../components/ui/Dropdown.tsx";
import { type Theme, useTheme } from "./theme.tsx";

export const THEMES: { value: Theme; label: string; Icon: LucideIcon }[] = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Monitor },
];

/** The themes, as part of a menu. */
export function ThemeItems() {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownRadioGroup value={theme}>
      {THEMES.map(({ value, label, Icon }) => (
        <DropdownRadioItem key={value} value={value} onSelect={() => { setTheme(value); }}>
          <Icon className="size-4" />{label}
        </DropdownRadioItem>
      ))}
    </DropdownRadioGroup>
  );
}

export function ThemeToggle({ className }: { className?: string }) {
  const { resolved } = useTheme();
  const Icon = resolved === "dark" ? Moon : Sun;
  return (
    <Dropdown>
      <DropdownTrigger asChild>
        <Button look="quiet" size="icon" aria-label="Change theme" className={className}><Icon className="size-4" /></Button>
      </DropdownTrigger>
      <DropdownContent align="end" className="min-w-36"><ThemeItems /></DropdownContent>
    </Dropdown>
  );
}
