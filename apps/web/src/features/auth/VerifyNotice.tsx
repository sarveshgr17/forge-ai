import { useMutation } from "@tanstack/react-query";
import { useApi, useUser } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";

/** For those who have not yet opened the link in our email. Until then they cannot use the AI. */
export function VerifyNotice({ className }: { className?: string }) {
  const api = useApi();
  const { email, isEmailVerified } = useUser();
  const resend = useMutation({ mutationFn: () => api.request("/api/auth/verify-email/resend", { method: "POST" }) });
  if (isEmailVerified) return null;
  return (
    <Notice
      tone="info"
      {...(className !== undefined && { className })}
      actions={
        <Button size="sm" disabled={resend.isPending || resend.isSuccess} onClick={() => { resend.mutate(); }}>
          {resend.isSuccess ? "Sent" : "Send again"}
        </Button>
      }
    >
      Confirm your email address to use the AI and to publish. We sent a link to {email}.
      {resend.error && <span className="block text-danger-fg">{messageOf(resend.error)}</span>}
    </Notice>
  );
}
