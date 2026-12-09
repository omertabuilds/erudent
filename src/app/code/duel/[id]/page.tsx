import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePlayer } from "@/lib/session";
import { algoDuelVisible } from "@/lib/code/algo-duel";
import { SiteHeaderView } from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";
import AlgoDuelRoom from "@/components/code/AlgoDuelRoom";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Algo duel — Erudent",
};

/** Hidden (404) unless NEXT_PUBLIC_FEATURE_CODE=1. */
export default async function AlgoDuelPage({ params }: { params: Promise<{ id: string }> }) {
  if (!algoDuelVisible()) notFound();
  const { id } = await params;
  await requirePlayer(`/code/duel/${id}`);
  return <AlgoDuelRoom duelId={id} header={<SiteHeaderView state="player" current="play" />} footer={<SiteFooter />} />;
}
