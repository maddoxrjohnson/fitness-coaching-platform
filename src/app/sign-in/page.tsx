import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import SignInForm from "@/components/dashboard/SignInForm";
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
    <main className="surface-felt sign-in">
      <header className="site-header">
        <Link href="/" aria-label="777 Training and Nutrition, home">
          <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
        </Link>
      </header>
      <section className="surface-panel sign-in-panel">
        <h1 className="display display-md m-0">Coach sign-in</h1>
        <Suspense fallback={<p className="m-0 text-[var(--color-text-muted)]">Loading</p>}>
          <SignIn />
        </Suspense>
      </section>
    </main>
  );
}
