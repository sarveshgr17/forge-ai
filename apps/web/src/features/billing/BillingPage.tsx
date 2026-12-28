import { type Billing, billingRedirectSchema } from "@forge/shared";
import { useMutation } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { cn } from "../../lib/cn.ts";
import { messageOf } from "../../lib/http.ts";
import { Card } from "../settings/SettingsLayout.tsx";
import { percentOf } from "./percent.ts";
import { useBilling } from "./useBilling.ts";

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

function Usage({ usage: { usedTokens, limitTokens, think } }: Pick<Billing, "usage">) {
  // A turn that was under way when the limit was reached can go over it.
  const shown = Math.min(100, Math.floor((usedTokens / limitTokens) * 100));
  const isFull = usedTokens >= limitTokens;
  return (
    <Card title="AI used today">
      <p className="text-2xl font-semibold tracking-[-0.03em] text-fg-heading tabular-nums">
        {percentOf(usedTokens, limitTokens)} of the daily limit
      </p>
      <div
        role="progressbar"
        aria-label="AI used today"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={shown}
        className="mt-4 h-2 overflow-hidden rounded-full bg-fg/[0.08]"
      >
        <div
          className={cn("h-full rounded-full", isFull ? "bg-danger" : "bg-linear-to-r/srgb from-brand-blue via-brand-violet to-brand-rose")}
          style={{ width: `${String(shown)}%` }}
        />
      </div>
      <p className="mt-3 text-fg-3">Every AI reply counts, and long ones count more. The limit resets at midnight UTC.</p>
      {think && think.limit !== null && (
        <p className="mt-3 flex justify-between border-t border-line pt-3">
          <span className="text-fg-2">Think messages today</span>
          <span className="text-fg-heading tabular-nums">{think.used} of {think.limit}</span>
        </p>
      )}
    </Card>
  );
}

function PlanCard({ billing: { isEnabled, subscription } }: { billing: Billing }) {
  const api = useApi();
  const { plan, status, currentPeriodEnd, cancelAtPeriodEnd } = subscription;
  const isPro = plan === "PRO";
  const redirect = useMutation({
    mutationFn: (page: "checkout" | "portal") =>
      api.json(`/api/billing/${page}`, billingRedirectSchema, { method: "POST" }),
    onSuccess: ({ url }) => { window.location.assign(url); },
  });
  const end = currentPeriodEnd === null ? undefined : date.format(new Date(currentPeriodEnd));
  return (
    <Card title="Plan">
      <p className="text-2xl font-semibold tracking-[-0.03em] text-fg-heading">{isPro ? "Pro" : "Free"}</p>
      {isPro && end !== undefined && (
        <p className="mt-1 text-fg-3">{cancelAtPeriodEnd ? "Ends on" : "Renews on"} {end}</p>
      )}
      {(status === "PAST_DUE" || status === "UNPAID") && (
        <Notice tone="warn" className="mt-3">Your last payment failed. Update your payment method.</Notice>
      )}
      {isEnabled ? (
        <div className="mt-4">
          <Button
            look={isPro ? "outline" : "primary"}
            disabled={redirect.isPending}
            onClick={() => { redirect.mutate(isPro ? "portal" : "checkout"); }}
          >
            {isPro ? "Manage subscription" : "Upgrade to Pro"}
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-fg-3">Payments are switched off on this server, so plans cannot be changed.</p>
      )}
      {redirect.error && <Notice className="mt-3">{messageOf(redirect.error)}</Notice>}
    </Card>
  );
}

export function BillingPage() {
  const [params] = useSearchParams();
  const billing = useBilling();
  return (
    <>
      <h2 className="sr-only">Plan and usage</h2>
      {params.get("checkout") === "success" && billing.data?.subscription.plan === "FREE" && (
        <Notice tone="info">
          Thank you. Your plan changes as soon as Stripe confirms the payment. Reload the page to check.
        </Notice>
      )}
      {billing.data ? (
        <>
          <PlanCard billing={billing.data} />
          <Usage usage={billing.data.usage} />
        </>
      ) : billing.error ? (
        <LoadError message={messageOf(billing.error)} onRetry={() => { void billing.refetch(); }} />
      ) : (
        <Loading />
      )}
    </>
  );
}
