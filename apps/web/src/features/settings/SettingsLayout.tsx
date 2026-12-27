import { CircleUserRound, CreditCard } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, Outlet } from "react-router";
import { cn } from "../../lib/cn.ts";

const TABS = [
  { to: "/settings", label: "Account", Icon: CircleUserRound },
  { to: "/billing", label: "Plan and usage", Icon: CreditCard },
];

export function SettingsLayout() {
  return (
    <div className="mx-auto w-full max-w-[960px] px-5 py-8 sm:px-8 sm:py-10">
      <h1 className="text-2xl font-semibold tracking-[-0.03em] text-fg-heading">Settings</h1>
      <div className="mt-8 grid gap-8 md:grid-cols-[190px_1fr]">
        <nav aria-label="Settings" className="flex gap-1 md:flex-col">
          {TABS.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  "flex h-9 items-center gap-2.5 rounded-lg px-3 text-fg-2 transition-colors hover:bg-fg/[0.06] hover:text-fg",
                  isActive && "bg-fg/[0.07] font-medium text-fg-heading",
                )}
            >
              <Icon className="size-4" />{label}
            </NavLink>
          ))}
        </nav>
        <div className="flex min-w-0 flex-col gap-5"><Outlet /></div>
      </div>
    </div>
  );
}

export function Card({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-5 shadow-surface sm:p-6">
      <h3 className="text-base font-semibold text-fg-heading">{title}</h3>
      {description !== undefined && <p className="mt-0.5 text-fg-3">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}
