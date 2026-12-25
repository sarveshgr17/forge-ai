import { X } from "lucide-react";
import { AlertDialog, Dialog as Primitive } from "radix-ui";
import type { ReactNode } from "react";
import { Button } from "./Button.tsx";
import { Notice } from "./Notice.tsx";

const OVERLAY = "fixed inset-0 z-40 bg-ink-900/40";
const BOX =
  "fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[min(92vw,30rem)] -translate-1/2 overflow-y-auto rounded-xl bg-white p-5 shadow-xl";
const DRAWER =
  "fixed inset-y-0 right-0 z-50 flex w-[min(92vw,24rem)] flex-col overflow-y-auto border-l border-line bg-white p-5 shadow-xl";

export function Dialog({
  title,
  side = "center",
  onClose,
  children,
}: {
  title: string;
  side?: "center" | "right";
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Primitive.Root open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Primitive.Portal>
        <Primitive.Overlay className={OVERLAY} />
        <Primitive.Content className={side === "right" ? DRAWER : BOX} aria-describedby={undefined}>
          <div className="mb-4 flex items-center justify-between">
            <Primitive.Title className="text-base font-semibold">{title}</Primitive.Title>
            <Primitive.Close asChild>
              <Button look="quiet" className="-mr-2 px-2" aria-label="Close"><X className="size-4" /></Button>
            </Primitive.Close>
          </div>
          {children}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

/** Asks before something that cannot be undone. */
export function Confirm({
  title,
  children,
  action,
  cancel = "Cancel",
  error,
  isPending = false,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  action: string;
  cancel?: string;
  error?: string | undefined;
  isPending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <AlertDialog.Root open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={OVERLAY} />
        <AlertDialog.Content className={BOX}>
          <AlertDialog.Title className="text-base font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-ink-700">{children}</AlertDialog.Description>
          {error !== undefined && <Notice className="mt-3">{error}</Notice>}
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Cancel asChild><Button>{cancel}</Button></AlertDialog.Cancel>
            {/* Not AlertDialog.Action, which closes before we know that it worked. */}
            <Button look="danger" disabled={isPending} onClick={onConfirm}>{action}</Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
