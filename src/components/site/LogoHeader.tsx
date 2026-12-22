import Image from "next/image";
import Link from "next/link";

/** The header of the public pages other than the home page: the wordmark, linking home. */
export default function LogoHeader() {
  return (
    <header className="site-header">
      <Link href="/" aria-label="777 Training and Nutrition, home">
        <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
      </Link>
    </header>
  );
}
