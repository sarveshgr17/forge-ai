import { X } from "lucide-react";
import { AlertDialog, Dialog as Primitive } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";
import { Button } from "./Button.tsx";
import { Notice } from "./Notice.tsx";

const OVERLAY = "fixed inset-0 z-50 animate-fade-in bg-black/45 backdrop-blur-[2px]";
/** Fills the screen and scrolls, so that a tall dialog is never cut off. */
const CENTER = "grid grid-cols-1 place-items-center overflow-y-auto p-4";
const BOX =
  "relative w-full max-w-md animate-pop-in rounded-2xl border border-line bg-surface p-6 text-fg shadow-float outline-none";
const DRAWER =
  "fixed inset-y-0 right-0 z-50 w-[min(92vw,24rem)] animate-slide-in overflow-y-auto border-l border-line bg-surface p-6 text-fg shadow-float outline-none";
const TITLE = "text-lg font-semibold tracking-tight text-fg-heading";

export function Dialog({
  title,
  description,
  side = "center",
  className,
  art,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  side?: "center" | "right";
  className?: string;
  /** Above the title, and as wide as the dialog. */
  art?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const content = (
    <Primitive.Content
      className={cn(side === "right" ? DRAWER : BOX, className)}
      {...(description === undefined && { "aria-describedby": undefined })}
    >
      {art}
      <Primitive.Title className={cn(TITLE, "pr-8")}>{title}</Primitive.Title>
      {description !== undefined && (
        <Primitive.Description className="mt-1 text-sm text-fg-3">{description}</Primitive.Description>
      )}
      <div className="mt-4">{children}</div>
      {/* Last, so that the focus starts in the content. */}
      <Primitive.Close asChild>
        <Button look="quiet" size="icon" className="absolute top-3.5 right-3.5 text-fg-3" aria-label="Close">
          <X className="size-4" />
        </Button>
      </Primitive.Close>
    </Primitive.Content>
  );
  return (
    <Primitive.Root open onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <Primitive.Portal>
        {side === "right" ? (
          <>
            <Primitive.Overlay className={OVERLAY} />
            {content}
          </>
        ) : (
          <Primitive.Overlay className={cn(OVERLAY, CENTER)}>{content}</Primitive.Overlay>
        )}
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
        <AlertDialog.Overlay className={cn(OVERLAY, CENTER)}>
          <AlertDialog.Content className={BOX}>
            <AlertDialog.Title className={TITLE}>{title}</AlertDialog.Title>
            <AlertDialog.Description className="mt-1 text-sm text-fg-3">{children}</AlertDialog.Description>
            {error !== undefined && <Notice className="mt-4">{error}</Notice>}
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild><Button look="quiet">{cancel}</Button></AlertDialog.Cancel>
              {/* Not AlertDialog.Action, which closes before we know that it worked. */}
              <Button look="danger" disabled={isPending} onClick={onConfirm}>{action}</Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Overlay>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
