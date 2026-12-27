import type { CSSProperties } from "react";
import { Toaster as Sonner } from "sonner";
import { useTheme } from "../../app/theme.tsx";

const COLORS = {
  "--normal-bg": "oklch(var(--bg-secondary))",
  "--normal-text": "oklch(var(--fg-primary))",
  "--normal-border": "oklch(var(--border))",
  "--border-radius": "16px",
} as CSSProperties;

export function Toaster() {
  const { resolved } = useTheme();
  return <Sonner theme={resolved} position="bottom-right" style={COLORS} toastOptions={{ className: "font-sans shadow-float" }} />;
}
