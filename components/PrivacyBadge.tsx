import Link from "next/link";
import { PRIVACY_BADGE } from "@/lib/site";

/** High-trust pill. Links to the public privacy notice. */
export function PrivacyBadge({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/privacy"
      className={`inline-flex max-w-full items-center justify-center rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 text-center text-xs font-medium leading-snug text-white/80 transition hover:border-white/30 hover:bg-white/10 hover:text-white ${className}`}
    >
      {PRIVACY_BADGE}
    </Link>
  );
}
