import { mailto } from "@/lib/mailto";

/** How to reach the client, under their name: the phone (for WhatsApp) and email on their record. Nothing when neither is set. */
export default function ContactLine({ phone, email }: { phone: string | null; email: string | null }) {
  if (!phone && !email) return null;
  return (
    <p className="dash-muted m-0 mt-1.5 [overflow-wrap:anywhere]">
      {phone}
      {phone && email ? " · " : null}
      {email ? (
        <a href={mailto(email)} className="underline underline-offset-4">
          {email}
        </a>
      ) : null}
    </p>
  );
}
