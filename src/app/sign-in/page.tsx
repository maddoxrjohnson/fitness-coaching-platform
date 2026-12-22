import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import SignInForm from "@/components/dashboard/SignInForm";
import PanelPage from "@/components/site/PanelPage";
import { coachAccess } from "@/lib/auth";
import { signInAction } from "./actions";

async function SignIn() {
  const access = await coachAccess();
  if (access === "open" || access === "signed-in") redirect("/app");
  if (access === "not-found") notFound();
  if (access === "not-configured")
    return <p className="m-0 text-[var(--color-text-muted)]">Sign-in is not set up on this server.</p>;
  return <SignInForm action={signInAction} />;
}

export default function Page() {
  return (
    <PanelPage footer={false}>
      <h1 className="display display-md m-0">Coach sign-in</h1>
      <Suspense fallback={<p className="m-0 text-[var(--color-text-muted)]">Loading</p>}>
        <SignIn />
      </Suspense>
    </PanelPage>
  );
}
