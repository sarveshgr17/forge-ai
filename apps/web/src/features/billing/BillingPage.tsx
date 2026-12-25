import { type Billing, billingRedirectSchema, billingSchema } from "@forge/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";

const number = new Intl.NumberFormat("en");
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-white p-5">
      <h2 className="font-medium text-ink-700">{title}</h2>
      {children}
    </section>
  );
}

function Usage({ usage: { usedTokens, limitTokens } }: Pick<Billing, "usage">) {
  // A turn that was under way when the limit was reached can go over it.
  const shown = Math.min(usedTokens, limitTokens);
  const isFull = usedTokens >= limitTokens;
  return (
    <Card title="Tokens used today">
      <p className="mt-2 text-xl font-semibold tabular-nums">
        {number.format(usedTokens)} of {number.format(limitTokens)}
      </p>
      <div
        role="progressbar"
        aria-label="Tokens used today"
        aria-valuemin={0}
        aria-valuemax={limitTokens}
        aria-valuenow={shown}
        className="mt-3 h-2 overflow-hidden rounded-full bg-brand-100"
      >
        <div
          className={`h-full rounded-full ${isFull ? "bg-danger-600" : "bg-brand-600"}`}
          style={{ width: `${String((shown / limitTokens) * 100)}%` }}
        />
      </div>
      <p className="mt-3 text-ink-500">Chat uses tokens. The count starts again at midnight UTC.</p>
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
      <p className="mt-2 text-xl font-semibold">{isPro ? "Pro" : "Free"}</p>
      {isPro && end !== undefined && (
        <p className="mt-1 text-ink-500">{cancelAtPeriodEnd ? "Ends on" : "Renews on"} {end}</p>
      )}
      {(status === "PAST_DUE" || status === "UNPAID") && (
        <Notice tone="warn" className="mt-3">Your last payment failed. Update your payment method.</Notice>
      )}
      {isEnabled ? (
        <div className="mt-4">
          <Button
            look={isPro ? "secondary" : "primary"}
            disabled={redirect.isPending}
            onClick={() => { redirect.mutate(isPro ? "portal" : "checkout"); }}
          >
            {isPro ? "Manage subscription" : "Upgrade to Pro"}
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-ink-500">Payments are switched off on this server, so plans cannot be changed.</p>
      )}
      {redirect.error && <Notice className="mt-3">{messageOf(redirect.error)}</Notice>}
    </Card>
  );
}

export function BillingPage() {
  const api = useApi();
  const [params] = useSearchParams();
  const billing = useQuery({
    queryKey: keys.billing,
    queryFn: ({ signal }) => api.json("/api/billing", billingSchema, { signal }),
  });
  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Plan and usage</h1>
      {params.get("checkout") === "success" && billing.data?.subscription.plan === "FREE" && (
        <Notice tone="info" className="mt-4">
          Thank you. Your plan changes as soon as Stripe confirms the payment. Reload the page to check.
        </Notice>
      )}
      {billing.data ? (
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <PlanCard billing={billing.data} />
          <Usage usage={billing.data.usage} />
        </div>
      ) : billing.error ? (
        <LoadError message={messageOf(billing.error)} onRetry={() => { void billing.refetch(); }} />
      ) : (
        <Loading />
      )}
    </>
  );
}
