import type { Metadata } from "next";
import { requirePlayer } from "@/lib/session";
import { parsePreset } from "@/lib/sprint-preset";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import SprintRoom from "@/components/SprintRoom";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sprint — Erudent",
};

export default async function SprintPage({
  searchParams,
}: {
  searchParams: Promise<{ preset?: string | string[]; start?: string | string[] }>;
}) {
  // Redirects anyone without a redeemed code, so the header is always the player's.
  await requirePlayer("/sprint");
  const { preset, start } = await searchParams;

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" />

      <main className="mx-auto w-full max-w-[1240px] flex-[1_0_auto] px-4 pt-8 pb-14 md:px-10">
        <SprintRoom preset={parsePreset(preset)} autoStart={start === "1"} />
      </main>

      <SiteFooter />
    </div>
  );
}
