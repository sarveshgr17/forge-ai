import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { BRAND, TAGLINE } from "../../brand/brand.ts";
import { HeroArt } from "../../brand/HeroArt.tsx";
import { buttonLook } from "../../components/ui/Button.tsx";
import { useStartFromPrompt } from "../projects/prompt.ts";
import { PromptBox } from "../projects/PromptBox.tsx";
import { EXAMPLE_PROMPTS } from "../templates/templates.ts";
import { Bento } from "./Bento.tsx";
import { Faq } from "./Faq.tsx";
import { MarketingFooter, MarketingHeader } from "./MarketingShell.tsx";
import { Showcase } from "./Showcase.tsx";

const HEADLINE = "display text-[34px] leading-[1.18] sm:text-[44px]";

export function LandingPage() {
  const start = useStartFromPrompt();
  const [prompt, setPrompt] = useState("");
  const first = useRef<HTMLTextAreaElement>(null);
  const last = useRef<HTMLTextAreaElement>(null);
  const { hash, key } = useLocation();
  // Links such as "/#features", also from another page. The key lets the same one work twice.
  useEffect(() => {
    if (hash === "") window.scrollTo(0, 0);
    else document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: "smooth" });
  }, [hash, key]);
  const submit = () => { start(prompt); };

  return (
    <div className="min-h-svh bg-paper">
      <MarketingHeader className="-mb-14" />
      <main>
        <section className="px-2 pb-2">
          <div className="relative isolate flex min-h-[max(632px,calc(100svh-8px))] flex-col overflow-hidden rounded-b-xl pt-14">
            <HeroArt drift className="top-14" />
            <div className="relative mx-auto flex w-full max-w-[826px] flex-1 flex-col items-center justify-center px-5 pb-[15svh] text-center">
              <h1 className="display animate-slide-up text-[38px] sm:text-[52px]">
                Build something with <span className="whitespace-nowrap">{BRAND}</span>
              </h1>
              <p className="mt-4 animate-slide-up text-base text-fg-3 [animation-delay:60ms]">{TAGLINE}</p>
              <div className="mt-8 w-full max-w-[660px] animate-slide-up [animation-delay:120ms]">
                <PromptBox value={prompt} onChange={setPrompt} onSubmit={submit} inputRef={first} suggestions={EXAMPLE_PROMPTS} />
              </div>
            </div>
          </div>
        </section>

        <section className="pt-28 pb-24 text-center">
          <h2 className={`${HEADLINE} mx-auto max-w-[760px] px-6`}>One platform<br />Endless possibilities</h2>
          <div className="mt-8 flex justify-center gap-2.5">
            <Link to="/templates" className={buttonLook({ size: "lg" })}>View templates</Link>
            <Link to="/signup" className={buttonLook({ look: "primary", size: "lg" })}>Start building</Link>
          </div>
          <div className="mt-16">
            <Showcase
              onPick={(text) => {
                setPrompt(text);
                window.scrollTo({ top: 0, behavior: "smooth" });
                first.current?.focus({ preventScroll: true });
              }}
            />
          </div>
        </section>

        <section id="features" className="mx-auto w-full max-w-[1200px] scroll-mt-20 px-6 pb-28">
          <h2 className={`${HEADLINE} mb-10 px-1`}>For building and beyond</h2>
          <Bento />
        </section>

        <section id="faq" className="scroll-mt-20 px-6 pb-28">
          <h2 className={`${HEADLINE} mb-10 text-center`}>Questions, answered</h2>
          <Faq />
        </section>

        <section className="relative isolate flex min-h-[500px] items-center justify-center overflow-hidden">
          <HeroArt view="band" className="dark bg-canvas" />
          <div className="relative mx-auto flex w-full max-w-[826px] flex-col items-center px-5 py-20 text-center">
            <h2 className={`${HEADLINE} text-white!`}>Ready to bring your idea to life?</h2>
            <div className="mt-9 w-full max-w-[500px]">
              <PromptBox
                value={prompt}
                onChange={setPrompt}
                onSubmit={submit}
                inputRef={last}
                label="Describe your idea"
                placeholder={`Ask ${BRAND} to create a prototype…`}
              />
            </div>
          </div>
        </section>
      </main>
      <MarketingFooter />
    </div>
  );
}
