import Link from "next/link";
import { GITHUB_REPO_URL, TRUST_BAR } from "@/lib/site";

export function TrustFooter({ className = "" }: { className?: string }) {
  return (
    <footer className={`mt-auto pt-10 text-center text-sm text-muted ${className}`}>
      <p className="mx-auto max-w-xl leading-relaxed">{TRUST_BAR}</p>
      <p className="mt-2">
        <a
          href={GITHUB_REPO_URL}
          className="text-question hover:underline"
          rel="noreferrer"
          target="_blank"
        >
          GitHub
        </a>
        <span aria-hidden="true"> · </span>
        <Link href="/privacy" className="text-question hover:underline">
          Privacy
        </Link>
      </p>
    </footer>
  );
}
