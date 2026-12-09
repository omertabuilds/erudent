import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePlayer } from "@/lib/session";
import { algoDuelVisible } from "@/lib/code/algo-duel";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import AlgoDuelLobby from "@/components/code/AlgoDuelLobby";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Code — Erudent",
};

/** The code discipline's play page. Hidden (404) unless NEXT_PUBLIC_FEATURE_CODE=1. */
export default async function CodePage() {
  if (!algoDuelVisible()) notFound();
  await requirePlayer("/code");

  return (
    <div className="flex min-h-screen flex-col bg-bg font-ui text-[17px] leading-[26px] text-text">
      <SiteHeaderView state="player" current="play" />
      <main className="flex-[1_0_auto]">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-4 px-4 pt-6 pb-16 md:px-10 md:pb-24">
          <AlgoDuelLobby />
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
