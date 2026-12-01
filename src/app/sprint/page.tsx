import type { Metadata } from "next";
import Link from "next/link";
import { requirePlayer } from "@/lib/session";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import SprintRoom from "@/components/SprintRoom";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sprint — Erudent",
};

export default async function SprintPage() {
  // Redirects anyone without a redeemed code, so the header is always the player's.
  await requirePlayer("/sprint");

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="mx-auto w-full max-w-[1240px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10">
        <SprintRoom />
        <div className="mx-auto mt-2 w-full max-w-[720px]">
          <Link
            href="/sprint/history"
            className="inline-flex min-h-11 items-center text-[14px] text-text-muted hover:text-text"
          >
            History
          </Link>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
