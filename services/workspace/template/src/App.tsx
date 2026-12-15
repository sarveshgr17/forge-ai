import { Sparkles } from "lucide-react";

export function App() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 text-slate-100">
      <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center shadow-xl">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-400">
          <Sparkles className="h-6 w-6" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Start building with Forge</h1>
        <p className="mt-2 text-sm text-slate-400">
          Describe what you want to create in the chat panel to generate and preview your app.
        </p>
      </div>
    </main>
  );
}

export default App;
