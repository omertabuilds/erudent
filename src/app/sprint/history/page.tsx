import type { Metadata } from "next";
import Link from "next/link";
import { requirePlayer } from "@/lib/session";
import { SPRINT_LABEL } from "@/lib/sprint";
import { sprintHistory, sprintHistoryStats } from "@/lib/sprint-client";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import { SprintHistoryView } from "@/components/SprintHistory";
import { quiet } from "@/components/ui";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `${SPRINT_LABEL} history — Erudent`,
};

async function load(supabase: Parameters<typeof sprintHistory>[0]) {
  const [runs, stats] = await Promise.all([
    sprintHistory(supabase).catch(() => null), // the screen says the load failed
    sprintHistoryStats(supabase),
  ]);
  return { runs, stats, now: Date.now() };
}

export default async function SprintHistoryPage() {
  const { supabase } = await requirePlayer("/sprint/history");
  const { runs, stats, now } = await load(supabase);

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="mx-auto w-full max-w-[1240px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10">
        <div className="mx-auto w-full max-w-[720px]">
          <Link href="/sprint" className={quiet}>
            Back to {SPRINT_LABEL}
          </Link>
          <h1 className="mt-1.5 mb-6 text-[32px] leading-none font-semibold tracking-[-0.045em]">
            {SPRINT_LABEL} history
          </h1>
          <SprintHistoryView runs={runs} stats={stats} now={now} />
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
