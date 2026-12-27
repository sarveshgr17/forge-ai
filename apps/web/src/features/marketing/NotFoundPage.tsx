import { Link } from "react-router";
import { HeroArt } from "../../brand/HeroArt.tsx";
import { Logo } from "../../brand/Logo.tsx";
import { buttonLook } from "../../components/ui/Button.tsx";

export function NotFoundPage() {
  return (
    <main className="relative grid min-h-svh place-items-center overflow-hidden bg-paper px-6">
      <HeroArt className="opacity-60" />
      <div className="relative text-center">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <p className="display text-[96px]">404</p>
        <h1 className="mt-2 text-xl font-semibold text-fg-heading">This page does not exist</h1>
        <p className="mt-2 text-fg-2">The link may be broken, or the page may have moved.</p>
        <Link to="/" className={`${buttonLook({ look: "primary", size: "lg" })} mt-8`}>Back to home</Link>
      </div>
    </main>
  );
}
