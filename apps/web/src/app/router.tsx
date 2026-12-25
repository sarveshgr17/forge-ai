import { Navigate, Outlet, type RouteObject, useLocation } from "react-router";
import { Button } from "../components/ui/Button.tsx";
import { LoadError, Loading } from "../components/ui/Notice.tsx";
import { AuthPage } from "../features/auth/AuthPage.tsx";
import { BillingPage } from "../features/billing/BillingPage.tsx";
import { ProjectsPage } from "../features/projects/ProjectsPage.tsx";
import { WorkspacePage } from "../features/workspace/Workspace.tsx";
import { ignore } from "../lib/http.ts";
import { AppShell } from "./AppShell.tsx";
import { UserProvider } from "./providers.tsx";
import { useAuth, useAuthState } from "./services.ts";

/** Waits until it is known who the user is. */
function Root() {
  const auth = useAuth();
  const state = useAuthState();
  if (state.status === "loading") return <Loading />;
  if (state.status === "unreachable") {
    const retry = () => { auth.refresh().catch(ignore); };
    return <LoadError message={state.message} onRetry={retry} />;
  }
  return <Outlet />;
}

function SignedIn() {
  const state = useAuthState();
  const { pathname, search } = useLocation();
  if (state.status !== "signed-in") {
    return <Navigate to="/login" replace state={{ from: pathname + search }} />;
  }
  const { user } = state.session;
  return <UserProvider key={user.id} user={user}><Outlet /></UserProvider>;
}

function SignedOut() {
  const { status } = useAuthState();
  const { state } = useLocation() as { state: { from?: string } | null };
  return status === "signed-in" ? <Navigate to={state?.from ?? "/"} replace /> : <Outlet />;
}

function Crash() {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3">
      <p>Something went wrong on this page.</p>
      <Button onClick={() => { window.location.assign("/"); }}>Go to your projects</Button>
    </div>
  );
}

export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <Crash />,
    children: [
      {
        element: <SignedOut />,
        children: [
          { path: "/login", element: <AuthPage key="login" mode="login" /> },
          { path: "/signup", element: <AuthPage key="signup" mode="signup" /> },
        ],
      },
      {
        element: <SignedIn />,
        children: [
          {
            element: <AppShell />,
            children: [
              { path: "/", element: <ProjectsPage /> },
              { path: "/billing", element: <BillingPage /> },
            ],
          },
          { path: "/projects/:projectId", element: <WorkspacePage /> },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
];
