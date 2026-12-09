import { caption } from "@/components/ui";
import { gutter } from "@/components/SiteHeader";

export default function SiteFooter() {
  return (
    <footer className={`flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-hairline py-5 ${caption} ${gutter}`}>
      <span>© 2026 Erudent · Built by Omerta</span>
      <a
        href="https://www.instagram.com/omertabuilds/"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center font-semibold text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text"
      >
        Omerta on Instagram
      </a>
    </footer>
  );
}
