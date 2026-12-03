import Image from "next/image";

const RANK_FILES = ["rank-1-novice", "rank-2-apprentice", "rank-3-scholar", "rank-4-savant", "rank-5-sage", "rank-6-erudite"];

/**
 * The art behind a player: their own reviewed banner if they've set one (a photo or an animated
 * GIF), otherwise their rank's mountain. Fills its positioned parent. Decorative.
 * `tier` is 1–6, or 0 while unranked (the Novice art). `position` places the rank art only.
 */
export default function BannerImage({
  custom,
  tier,
  sizes,
  priority = false,
  position = "object-center",
}: {
  custom: string | null | undefined;
  tier: number;
  sizes: string;
  priority?: boolean;
  position?: string;
}) {
  if (custom) {
    // A reviewed upload on Supabase Storage, maybe an animated GIF: next/image would freeze or re-encode it.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={custom} alt="" className="absolute inset-0 size-full object-cover" />;
  }
  return (
    <Image
      src={`/images/banners/${RANK_FILES[Math.max(1, Math.min(6, tier)) - 1]}.jpg`}
      alt=""
      fill
      priority={priority}
      sizes={sizes}
      className={`object-cover ${position}`}
    />
  );
}
