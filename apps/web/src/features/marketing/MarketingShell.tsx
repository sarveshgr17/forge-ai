import { Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Outlet } from "react-router";
import { useAuthState } from "../../app/services.ts";
import { ThemeToggle } from "../../app/ThemeToggle.tsx";
import { BRAND, TAGLINE } from "../../brand/brand.ts";
import { Logo, LogoMark } from "../../brand/Logo.tsx";
import { Button, buttonLook } from "../../components/ui/Button.tsx";
import { cn } from "../../lib/cn.ts";

const PRODUCT = [
  { to: "/#features", label: "Features" },
  { to: "/templates", label: "Templates" },
  { to: "/#faq", label: "FAQ" },
];
const VISITOR = [{ to: "/login", label: "Sign in" }, { to: "/signup", label: "Create an account" }];
const USER = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/projects", label: "Projects" },
  { to: "/settings", label: "Settings" },
];

/** See-through on top of the page, and blurred paper once it is scrolled. */
export function MarketingHeader({ className }: { className?: string }) {
  const isSignedIn = useAuthState().status === "signed-in";
  const [isScrolled, setIsScrolled] = useState(() => window.scrollY > 8);
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    const listen = () => { setIsScrolled(window.scrollY > 8); };
    window.addEventListener("scroll", listen, { passive: true });
    return () => { window.removeEventListener("scroll", listen); };
  }, []);
  const Icon = isOpen ? X : Menu;
  return (
    <header
      className={cn(
        "sticky top-0 z-40 border-b border-transparent transition-[background-color,border-color,backdrop-filter] duration-200",
        (isScrolled || isOpen) && "border-line bg-paper/85 backdrop-blur-xl",
        className,
      )}
    >
      <div className="relative mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between px-6">
        <Logo />
        <nav aria-label="Main" className="absolute left-1/2 hidden -translate-x-1/2 items-center md:flex">
          {PRODUCT.map(({ to, label }) => (
            <Link key={to} to={to} className="flex h-8 items-center rounded-full px-3 text-fg-2 transition-colors hover:text-fg-heading">
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          {isSignedIn ? (
            <Link to="/dashboard" className={buttonLook({ look: "primary", size: "sm" })}>Dashboard</Link>
          ) : (
            <>
              <Link to="/login" className={cn(buttonLook({ size: "sm" }), "max-sm:hidden")}>Sign in</Link>
              <Link to="/signup" className={buttonLook({ look: "primary", size: "sm" })}>Get started</Link>
            </>
          )}
          <Button
            look="quiet"
            size="icon"
            className="md:hidden"
            aria-label={isOpen ? "Close menu" : "Open menu"}
            aria-expanded={isOpen}
            onClick={() => { setIsOpen(!isOpen); }}
          >
            <Icon className="size-[18px]" />
          </Button>
        </div>
      </div>
      {isOpen && (
        <nav aria-label="Menu" className="animate-fade-in border-t border-line px-4 pt-2 pb-4 md:hidden">
          {[...PRODUCT, ...(isSignedIn ? USER : VISITOR)].map(({ to, label }) => (
            <Link
              key={to}
              to={to}
              onClick={() => { setIsOpen(false); }}
              className="block rounded-lg px-3 py-2.5 text-[15px] text-fg-2 hover:bg-fg/[0.05]"
            >
              {label}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}

function FooterLinks({ title, links }: { title: string; links: { to: string; label: string }[] }) {
  return (
    <nav aria-label={title} className="flex flex-col items-start gap-2.5 text-[15px]">
      <h3 className="mb-1 font-semibold">{title}</h3>
      {links.map(({ to, label }) => (
        <Link key={to} to={to} className="text-white/70 transition-colors hover:text-white">{label}</Link>
      ))}
    </nav>
  );
}

export function MarketingFooter() {
  const isSignedIn = useAuthState().status === "signed-in";
  return (
    <footer className="dark bg-depth text-white">
      <div className="mx-auto grid w-full max-w-[1200px] gap-12 px-6 pt-20 pb-10 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <LogoMark className="size-10" />
          <p className="mt-4 max-w-64 leading-relaxed text-white/55">{TAGLINE}</p>
        </div>
        <FooterLinks title="Product" links={PRODUCT} />
        <FooterLinks title="Account" links={isSignedIn ? USER : VISITOR} />
        <div>
          <h3 className="mb-2 text-[15px] font-semibold">Appearance</h3>
          <ThemeToggle className="-ml-2 text-white/80 hover:bg-white/10 hover:text-white data-[state=open]:bg-white/10" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-2 border-t border-white/10 px-6 py-6 text-white/45">
        <span>© {new Date().getFullYear()} {BRAND}</span>
        <span>Made with React, Fastify and Gemini</span>
      </div>
    </footer>
  );
}

export function MarketingShell() {
  return (
    <div className="min-h-svh bg-paper">
      <MarketingHeader />
      <main><Outlet /></main>
      <MarketingFooter />
    </div>
  );
}
