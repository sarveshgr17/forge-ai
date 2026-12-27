import { Dialog } from "../components/ui/Dialog.tsx";
import { Kbd } from "../components/ui/Kbd.tsx";
import { MOD_KEY } from "../lib/platform.ts";

const SHORTCUTS: [string, string[]][] = [
  ["Open the command menu", [MOD_KEY, "K"]],
  ["Collapse or expand the sidebar", [MOD_KEY, "B"]],
  ["Save the open file", [MOD_KEY, "S"]],
  ["Send a message", ["Enter"]],
  ["New line in a message", ["Shift", "Enter"]],
  ["Close a dialog or menu", ["Esc"]],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose}>
      <ul className="divide-y divide-line">
        {SHORTCUTS.map(([label, shortcut]) => (
          <li key={label} className="flex items-center justify-between py-2.5 text-fg-2">
            {label}
            <span className="flex gap-1">{shortcut.map((key) => <Kbd key={key}>{key}</Kbd>)}</span>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
