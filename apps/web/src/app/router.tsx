import { TriangleAlert } from "lucide-react";
import { Navigate, Outlet, type RouteObject, useLocation } from "react-router";
import { Button, buttonLook } from "../components/ui/Button.tsx";
import { LoadError, Loading } from "../components/ui/Notice.tsx";
import { AuthPage } from "../features/auth/AuthPage.tsx";
import { ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from "../features/auth/EmailPages.tsx";
import { BillingPage } from "../features/billing/BillingPage.tsx";
import { LandingPage } from "../features/marketing/LandingPage.tsx";
import { MarketingShell } from "../features/marketing/MarketingShell.tsx";
import { NotFoundPage } from "../features/marketing/NotFoundPage.tsx";
import { DashboardPage } from "../features/projects/DashboardPage.tsx";
import { ProjectsPage } from "../features/projects/ProjectsPage.tsx";
import { AccountPage } from "../features/settings/AccountPage.tsx";
import { SettingsLayout } from "../features/settings/SettingsLayout.tsx";
import { TemplatesPage } from "../features/templates/TemplatesPage.tsx";
import { WorkspacePage } from "../features/workspace/Workspace.tsx";
import { ignore } from "../lib/http.ts";
import { AppShell } from "./AppShell.tsx";
import { Commands } from "./Commands.tsx";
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
  if (state.status === "signed-out") return <Outlet />;
  const { user } = state.session;
  return (
    <UserProvider key={user.id} user={user}>
      <Commands><Outlet /></Commands>
    </UserProvider>
  );
}

function SignedIn() {
  const { status } = useAuthState();
  const { pathname, search } = useLocation();
  if (status !== "signed-in") return <Navigate to="/login" replace state={{ from: pathname + search }} />;
  return <Outlet />;
}

/** Hands on the state, which can hold what a visitor wants to build. */
function SignedOut() {
  const { status } = useAuthState();
  const { state } = useLocation() as { state: { from?: string; prompt?: string } | null };
  if (status !== "signed-in") return <Outlet />;
  return <Navigate to={state?.from ?? "/dashboard"} replace state={state?.prompt === undefined ? null : { prompt: state.prompt }} />;
}

/** For everybody: within the app for those who are signed in, and like the landing page for others. */
function PublicShell() {
  return useAuthState().status === "signed-in" ? <AppShell /> : <MarketingShell />;
}

function Crash() {
  return (
    <div className="grid min-h-svh place-items-center bg-paper p-6">
      <div role="alert" className="w-full max-w-lg rounded-2xl border border-line bg-surface p-6 shadow-float">
        <TriangleAlert className="mb-3 size-5 text-danger-fg" />
        <h1 className="text-lg font-semibold text-fg-heading">Something went wrong on this page</h1>
        <p className="mt-1 text-fg-3">Loading it again usually helps.</p>
        <div className="mt-5 flex gap-2">
          <Button look="primary" onClick={() => { window.location.reload(); }}>Reload</Button>
          <a href="/dashboard" className={buttonLook()}>Go to your projects</a>
        </div>
      </div>
    </div>
  );
}

export const routes: RouteObject[] = [
  {
    element: <Root />,
    errorElement: <Crash />,
    children: [
      { path: "/", element: <LandingPage /> },
      { element: <PublicShell />, children: [{ path: "/templates", element: <TemplatesPage /> }] },
      {
        element: <SignedOut />,
        children: [
          { path: "/login", element: <AuthPage key="login" mode="login" /> },
          { path: "/signup", element: <AuthPage key="signup" mode="signup" /> },
        ],
      },
      // Not only for those who are signed out: links from emails open anywhere.
      { path: "/forgot-password", element: <ForgotPasswordPage /> },
      { path: "/reset-password", element: <ResetPasswordPage /> },
      { path: "/verify-email", element: <VerifyEmailPage /> },
      {
        element: <SignedIn />,
        children: [
          {
            element: <AppShell />,
            children: [
              { path: "/dashboard", element: <DashboardPage /> },
              { path: "/projects", element: <ProjectsPage /> },
              {
                element: <SettingsLayout />,
                children: [
                  { path: "/settings", element: <AccountPage /> },
                  { path: "/billing", element: <BillingPage /> }, // Stripe sends users back to this path
                ],
              },
            ],
          },
          { path: "/projects/:projectId", element: <WorkspacePage /> },
        ],
      },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];
