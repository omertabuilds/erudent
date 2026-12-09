"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { ALGO_DUEL_MINUTES, algoDuelApi, algoDuelError } from "@/lib/code/algo-duel";

const POLL_MS = 2000;

// Same class strings as the math Lobby card.
const card = "min-w-0 rounded-(--radius-lg) border border-line bg-surface";
const primary =
  "inline-flex h-11 flex-none cursor-pointer items-center rounded-(--radius-md) bg-text px-[26px] text-[15px] font-semibold text-bg hover:bg-text/90 disabled:cursor-default disabled:opacity-40";
const quiet = "inline-flex min-h-11 cursor-pointer items-center text-[14px] text-text-muted hover:text-text disabled:cursor-default disabled:opacity-40";
const mono = "font-mono text-[12px] tracking-[0.04em] text-text-muted uppercase";

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

/** The Algo Duel play card (T-68, minimal). Find match polls the ranked code queue. */
export default function AlgoDuelLobby() {
  const router = useRouter();
  const sb = useRef(createClient()).current;
  const [searching, setSearching] = useState(false);
  const [waitedSec, setWaitedSec] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!searching) return;
    let stop = false;
    const started = Date.now();
    const tick = async () => {
      if (stop) return;
      setWaitedSec(Math.floor((Date.now() - started) / 1000));
      try {
        const id = await algoDuelApi.joinQueue(sb);
        if (id && !stop) {
          stop = true;
          router.push(`/code/duel/${id}`);
        }
      } catch (e) {
        stop = true;
        setSearching(false);
        setError(algoDuelError(e));
      }
    };
    tick();
    const t = setInterval(tick, POLL_MS);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [searching, sb, router]);

  async function cancel() {
    setSearching(false);
    await algoDuelApi.leaveQueue(sb).catch(() => {});
  }

  return (
    <section aria-labelledby="algo-title" className={`${card} flex flex-col gap-[18px] px-5 py-5 md:px-6 md:py-[22px]`}>
      <div>
        <h2 id="algo-title" className="text-[24px] leading-tight font-semibold tracking-[-0.035em]">
          Algo duel
        </h2>
        <p className={`${mono} mt-1`}>1 problem · {ALGO_DUEL_MINUTES}:00 · Python · Code rating at stake</p>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        {searching ? (
          <div className="flex flex-wrap items-center gap-3.5">
            <p
              aria-live="polite"
              className="flex h-11 items-center gap-2.5 rounded-(--radius-md) border border-[#2c2c33] px-[18px] font-mono text-[13px] tabular-nums"
            >
              <span aria-hidden="true" className="size-[7px] rounded-full bg-accent" />
              {`SEARCHING · ${clock(waitedSec)}`}
            </p>
            <button type="button" onClick={cancel} className={quiet}>
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setWaitedSec(0);
              setSearching(true);
            }}
            className={primary}
          >
            Find match
          </button>
        )}
      </div>

      <p className="-mt-2 text-[13px] text-text-muted">More hidden tests passed wins. Same count: the earlier submission wins. Pasting is off.</p>

      {error && (
        <p role="alert" className="text-[14px] font-medium text-accent-text">
          {error}
        </p>
      )}
    </section>
  );
}
