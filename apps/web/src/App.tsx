import { RoleSchema } from "@forge/common";

export function App() {
  const defaultRole = RoleSchema.parse("OWNER");
  return (
    <main className="min-h-screen flex items-center justify-center bg-slate-950 text-slate-100">
      <div className="text-center space-y-2">
        <h1 className="text-2xl font-semibold">Forge</h1>
        <p className="text-sm text-slate-400">Phase 0 workspace ready ({defaultRole})</p>
      </div>
    </main>
  );
}
