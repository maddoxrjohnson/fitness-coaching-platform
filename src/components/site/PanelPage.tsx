import type { ReactNode } from "react";
import LogoHeader from "./LogoHeader";
import SiteFooter from "./SiteFooter";

/**
 * A public page that is one panel on the felt: the logo above it, linking home, and the site's footer below.
 * `panelClass` is added to the panel's own classes; `footer={false}` leaves the footer out.
 */
export default function PanelPage({ children, panelClass, footer = true }: { children: ReactNode; panelClass?: string; footer?: boolean }) {
  return (
    <>
      <main className="surface-felt sign-in">
        <LogoHeader />
        <section className={panelClass ? `surface-panel sign-in-panel ${panelClass}` : "surface-panel sign-in-panel"}>{children}</section>
      </main>
      {footer ? <SiteFooter /> : null}
    </>
  );
}
