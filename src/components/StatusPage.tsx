import Link from "next/link";
import Mark from "@/components/Mark";

/** 404 and error: the Σ mark centered, one line, back to /play. */
export default function StatusPage({ line, code }: { line: string; code?: string }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-bg px-4 text-center font-ui text-text">
      <Mark size={64} />
      {code && <p className="-mb-3 text-[13px] font-semibold tracking-[0.08em] uppercase tabular-nums text-ink-muted">{code}</p>}
      <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.03em] text-balance text-ink">{line}</h1>
      <Link
        href="/play"
        className="inline-flex h-[46px] items-center rounded-(--r-md) bg-ink px-[22px] text-[15px] text-on-ink font-bold hover:bg-ink/90"
      >
        Back to Play
      </Link>
    </main>
  );
}
