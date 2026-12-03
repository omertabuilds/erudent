import type { SupabaseClient } from "@supabase/supabase-js";
import type { SprintOp, SprintSettings } from "@/lib/sprint";
import { USERNAME_MESSAGES, type UsernameProblem } from "@/lib/username";

/**
 * Typed wrappers for every database function the app calls.
 * The browser never reads duel or practice tables directly: answers stay on the server.
 * Signed-in players may read their own sprint rows (sprint_runs, sprint_answers), never write them.
 */

export type Slot = "A" | "B" | "C";

export type MatchQuestion = {
  slot: Slot;
  points: number;
  tier: number;
  topic: string;
  prompt: string;
  answer?: string; // only after the match ends
  solution?: string; // only after the match ends
};

/** Public profile style get_match adds to each player, for the duel screen's player cards. */
export type MatchCard = Pick<ProfileStyle, "banner" | "accent"> & {
  avatar_path: string | null;
  /** A reviewed custom banner in the "banners" bucket, or null for the rank banner. */
  banner_path?: string | null;
  wins: number;
  losses: number;
  draws: number;
};

export type MatchState = {
  id: string;
  mode: "ranked" | "friend" | "async";
  /** void: both players left without answering anything (abandoned-match sweeper). No result, no Elo change. */
  status: "waiting" | "active" | "finished" | "void";
  invite_code: string | null;
  server_now: string;
  started_at: string | null;
  ends_at: string | null;
  forfeited_by: string | null;
  /** True when forfeited_by gave up on purpose (forfeit_match); false means they disconnected. */
  resigned: boolean;
  me: {
    user_id: string;
    username: string;
    elo_before: number;
    elo_after: number | null;
    score: number;
    result: "win" | "loss" | "draw" | null;
    focus_strikes: number;
    rank: string;
    /** answered_at is the server's stamp of the submission. */
    answers: { slot: Slot; answer: string | null; correct: boolean; answered_at: string }[];
  } & MatchCard;
  opponent: ({
    username: string;
    is_ghost: boolean;
    elo_before: number;
    elo_after: number | null;
    score: number | null;
    result: "win" | "loss" | "draw" | null;
    solved: Slot[];
    /** When each solved slot was solved (server time). Recorded runs: start + the run's own time. */
    solved_at: Partial<Record<Slot, string>>;
    /** Later of their last heartbeat and the match start: what claim_forfeit counts 30s from. null for recorded runs. */
    last_seen: string | null;
    rank: string;
  } & MatchCard) | null;
  questions: MatchQuestion[];
};

export type SubmitResult = {
  status: "ok" | "invalid_format" | "already_answered" | "time_up" | "not_started" | "match_over";
  correct?: boolean;
};

export type FocusResult = { status: "warning" | "forfeited_question" | "flagged" | "ignored"; slot?: Slot };

export type LeaderboardRow = {
  place: number;
  username: string;
  elo: number;
  rank: string;
  wins: number;
  losses: number;
  draws: number;
};

/** Banner art presets (profiles.banner). */
export const BANNERS = ["grid", "mountain", "construction", "solid"] as const;
export type Banner = (typeof BANNERS)[number];

/** Banner, accent (0 = rank hue, 1–6 = a rank hue) and tagline, as update_profile_style saves them. */
export type ProfileStyle = { banner: Banner; accent: number; tagline: string | null };

/** The signed-in player. needs_rename is private: only they can see it. */
export type MyPlayer = ProfileStyle & {
  id: string;
  username: string;
  elo: number;
  matches_played: number;
  wins: number;
  losses: number;
  draws: number;
  needs_rename: boolean;
  /** Storage path in the "avatars" bucket, or null for the initial-letter avatar. */
  avatar_path: string | null;
  /** Public URL built from avatar_path. */
  avatar_url: string | null;
  /** Storage path in the "banners" bucket, or null for the rank banner. */
  banner_path: string | null;
  banner_url: string | null;
  /** Your latest upload of each kind, as only you see it: waiting for review, turned down today, or null. */
  avatar_review: MediaReviewState;
  banner_review: MediaReviewState;
};

/** Profile media that goes through review (lib/media.ts). */
export type MediaKind = "avatar" | "banner";
export type MediaReviewState = "pending" | "rejected" | null;

/** Public URL of a reviewed file: pictures in "avatars", banners in "banners". */
export const mediaUrl = (sb: SupabaseClient, kind: MediaKind, path: string | null | undefined) =>
  path ? sb.storage.from(kind === "avatar" ? "avatars" : "banners").getPublicUrl(path).data.publicUrl : null;
export const avatarUrl = (sb: SupabaseClient, path: string | null) => mediaUrl(sb, "avatar", path);
export const bannerUrl = (sb: SupabaseClient, path: string | null | undefined) => mediaUrl(sb, "banner", path);

export type ProfileSummary = {
  username: string;
  elo: number;
  rank: string;
  matches_played: number;
  wins: number;
  losses: number;
  draws: number;
  created_at: string;
};

/** A row of the public profiles table, as api.publicPlayers reads it. */
export type PublicPlayer = {
  username: string;
  elo: number;
  matches_played: number;
  tagline: string | null;
  avatar_path: string | null;
  avatar_url: string | null;
  banner_path: string | null;
  banner_url: string | null;
};

export type RecentMatch = {
  match_id: string;
  mode: "ranked" | "friend" | "async";
  finished_at: string;
  result: "win" | "loss" | "draw" | null;
  elo_before: number;
  elo_after: number | null;
  opponent: string | null;
  score: number;
  opponent_score: number | null;
};

/** Question tiers 1–6, named like the ranks (rank_name in the database). */
export const TIER_NAMES = ["Novice", "Apprentice", "Scholar", "Savant", "Sage", "Erudite"] as const;
export const tierName = (tier: number) => TIER_NAMES[tier - 1] ?? `Tier ${tier}`;

/** A practice question. Never has the answer: that comes back only after you answer or skip. */
export type PracticeQuestion = {
  question_id: string;
  tier: number;
  topic: string;
  prompt: string;
  auto: boolean; // auto tier on?
  selected_tier: number; // tier the next question comes from (can differ from `tier` right after a switch)
  min_tier: number; // auto stays inside min_tier..max_tier
  max_tier: number;
  progress: number | null; // auto: 0–1 toward the next tier. null on a fixed tier
};

export type PracticeResult =
  | { status: "invalid_format" } // not an integer or fraction: the question isn't used up
  | { status: "no_question" }
  | { status: "ok"; correct: boolean; answer: string; solution: string; streak: number; tier: number; progress: number | null };

export type PracticeStats = {
  attempted: number; // skips count as attempted
  correct: number;
  streak: number;
  best_streak: number;
  auto: boolean;
  tier: number | null; // null until you've practiced once
  min_tier: number;
  max_tier: number;
  by_tier: { tier: number; attempted: number; correct: number }[];
};

/** Which settings a sprint run used (sprint_runs.preset). */
export const SPRINT_PRESETS = ["zetamac", "custom"] as const;
export type SprintPreset = (typeof SPRINT_PRESETS)[number];

/** Review state of a sprint run (sprint_runs.status). */
export const SPRINT_RUN_STATUSES = ["pending", "verified", "rejected", "expired"] as const;
export type SprintRunStatus = (typeof SPRINT_RUN_STATUSES)[number];

/** What a sprint pace curve is measured against: your best run, or the average of your last 10. */
export const SPRINT_PACE_AGAINST = ["pb", "avg10"] as const;
export type SprintPaceAgainst = (typeof SPRINT_PACE_AGAINST)[number];

/** What the browser reported about a run. The column defaults to {}, so every key may be missing. */
export type SprintClientMeta = { tab_switches?: number; paste_attempts?: number; user_agent?: string };

/** One key press in a run's keylog. */
export type SprintKey = { t_ms: number; key: string };

/** A row of sprint_runs. In the browser, only its owner can read it; only server code writes it. */
export type SprintRun = {
  id: string;
  user_id: string;
  seed: string;
  settings: SprintSettings;
  preset: SprintPreset;
  score: number;
  duration_sec: number;
  started_at: string;
  submitted_at: string | null; // null until submitted
  ended_at: string | null; // when it left pending; null while pending
  status: SprintRunStatus;
  reject_reason: string | null;
  client_meta: SprintClientMeta;
  keylog: SprintKey[];
};

/** A row of sprint_answers. Readable by the owner of its run. */
export type SprintAnswer = {
  run_id: string;
  problem_index: number;
  typed_value: string | null;
  correct: boolean;
  t_ms: number;
  op: SprintOp | null; // the problem's operation
  display: string | null; // the problem as shown
};

/** Your stats over your verified sprint runs. Dates are when a run ended. */
export type SprintStatsResult = {
  pb: { score: number; runId: string; date: string | null } | null; // zetamac only
  last10Avg: number | null;
  totalRuns: number;
  trend: { date: string | null; score: number }[]; // last 50 runs, oldest first
  perOp: Record<SprintOp, { count: number; avgMs: number | null }>; // correct answers, all runs
  slowest: { display: string; ms: number }[]; // up to 5 correct answers from the last 10 runs, longest first
};

/** One of your ended sprint runs, as listed by get_sprint_runs. */
export type SprintHistoryRun = {
  date: string; // when it ended
  score: number;
  preset: SprintPreset;
  status: Exclude<SprintRunStatus, "pending">;
  settings: SprintSettings | null; // null unless the preset is custom
};

/** A page of sprint history. A null cursor means there are no more runs. */
export type SprintRunsPage = { runs: SprintHistoryRun[]; cursor: string | null };

async function call<T>(sb: SupabaseClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const api = {
  /** Signed in. True once you've redeemed an invitation code. */
  hasAccess: (sb: SupabaseClient) => call<boolean>(sb, "has_access"),
  /** Signed in. Null if you haven't made a profile yet. */
  myPlayer: async (sb: SupabaseClient): Promise<MyPlayer | null> => {
    const p = (await call<Omit<MyPlayer, "avatar_url" | "banner_url">[]>(sb, "my_player"))[0];
    return p ? { ...p, avatar_url: avatarUrl(sb, p.avatar_path), banner_url: bannerUrl(sb, p.banner_path) } : null;
  },
  /** Signed in. Saves banner, accent and tagline together. Trims the tagline; empty → null. */
  updateProfileStyle: (sb: SupabaseClient, style: ProfileStyle) =>
    call<ProfileStyle>(sb, "update_profile_style", { p_banner: style.banner, p_accent: style.accent, p_tagline: style.tagline }),
  /** Signed in. Opens a review for a file you've uploaded to media-pending/<your id>/. Returns its id. */
  submitMedia: (sb: SupabaseClient, kind: MediaKind, path: string, mime: string) =>
    call<string>(sb, "submit_media", { p_kind: kind, p_path: path, p_mime: mime }),
  /** Signed in. Back to the initial picture or the rank banner; drops a pending upload of that kind. */
  clearProfileMedia: (sb: SupabaseClient, kind: MediaKind) => call<void>(sb, "clear_profile_media", { p_kind: kind }),
  createProfile: (sb: SupabaseClient, username: string, birthDate: string) =>
    call(sb, "create_profile", { p_username: username, p_birth_date: birthDate }),
  joinQueue: (sb: SupabaseClient) => call<string | null>(sb, "join_queue"),
  leaveQueue: (sb: SupabaseClient) => call<void>(sb, "leave_queue"),
  createFriendMatch: (sb: SupabaseClient) => call<{ match_id: string; code: string }>(sb, "create_friend_match"),
  joinFriendMatch: (sb: SupabaseClient, code: string) => call<string>(sb, "join_friend_match", { p_code: code }),
  getMatch: (sb: SupabaseClient, id: string) => call<MatchState>(sb, "get_match", { p_match: id }),
  submitAnswer: (sb: SupabaseClient, id: string, slot: Slot, answer: string) =>
    call<SubmitResult>(sb, "submit_answer", { p_match: id, p_slot: slot, p_answer: answer }),
  focusEvent: (sb: SupabaseClient, id: string, slot: Slot) =>
    call<FocusResult>(sb, "focus_event", { p_match: id, p_slot: slot }),
  heartbeat: (sb: SupabaseClient, id: string) => call<string>(sb, "heartbeat", { p_match: id }),
  claimForfeit: (sb: SupabaseClient, id: string) => call<{ status: string }>(sb, "claim_forfeit", { p_match: id }),
  /** Give up: a loss for you, a win for the opponent, Elo as usual. Countdown included. */
  forfeitMatch: (sb: SupabaseClient, id: string) =>
    call<{ status: "forfeited" | "time_up" | "match_over" | "not_started" }>(sb, "forfeit_match", { p_match: id }),
  finishMatch: (sb: SupabaseClient, id: string) => call<MatchState>(sb, "finish_match", { p_match: id }),
  myActiveMatch: (sb: SupabaseClient) => call<string | null>(sb, "my_active_match"),
  reportQuestion: (sb: SupabaseClient, id: string, slot: Slot, reason: string) =>
    call<void>(sb, "report_question", { p_match: id, p_slot: slot, p_reason: reason }),
  reportPlayer: (sb: SupabaseClient, id: string, reason: string) =>
    call<void>(sb, "report_player", { p_match: id, p_reason: reason }),
  /** Top players past placement. tier 1–6 filters; place stays global. Works signed out. */
  leaderboard: (sb: SupabaseClient, limit = 100, tier: number | null = null) =>
    call<LeaderboardRow[]>(sb, "get_leaderboard", { p_limit: limit, p_tier: tier }),
  /** Global place, or null while still in placement. Any case. Works signed out. */
  playerPlace: (sb: SupabaseClient, username: string) => call<number | null>(sb, "get_player_place", { p_username: username }),
  /** For /u/[username]. Any case. Null if there's no such player. Works signed out. */
  profile: async (sb: SupabaseClient, username: string) =>
    (await call<ProfileSummary[]>(sb, "get_profile", { p_username: username }))[0] ?? null,
  /**
   * Public profile fields for these usernames (profiles is world-readable). For the tagline and
   * picture on /u/[username] and the opponents' rank colors. Works signed out. Unknown names are skipped.
   */
  publicPlayers: async (sb: SupabaseClient, usernames: string[]): Promise<PublicPlayer[]> => {
    const names = [...new Set(usernames)];
    if (names.length === 0) return [];
    const { data, error } = await sb
      .from("profiles")
      .select("username, elo, matches_played, tagline, avatar_path, banner_path")
      .in("username", names);
    if (error) throw new Error(error.message);
    return (data as Omit<PublicPlayer, "avatar_url" | "banner_url">[]).map((p) => ({
      ...p,
      avatar_url: avatarUrl(sb, p.avatar_path),
      banner_url: bannerUrl(sb, p.banner_path),
    }));
  },
  /** Last 10 finished duels, newest first. Works signed out. */
  recentMatches: (sb: SupabaseClient, username: string) =>
    call<RecentMatch[]>(sb, "get_recent_matches", { p_username: username }),
  /** Signed in. Null if the name is allowed and free (your own counts as free), else why not. */
  checkUsername: (sb: SupabaseClient, username: string) =>
    call<UsernameProblem | null>(sb, "check_username", { p_username: username }),
  /** Signed in, and only when your name was flagged (myPlayer().needs_rename). */
  renameUsername: (sb: SupabaseClient, username: string) => call(sb, "rename_username", { p_username: username }),

  // Practice: solo, unrated, no timer.
  /**
   * Signed in. Tier 1–6 stays on that tier; null = auto, inside the range (null range = keep the saved one).
   * Same question until it's answered or skipped.
   */
  nextPracticeQuestion: (sb: SupabaseClient, tier: number | null, range: { min: number; max: number } | null = null) =>
    call<PracticeQuestion>(sb, "next_practice_question", { p_tier: tier, p_min: range?.min ?? null, p_max: range?.max ?? null }),
  /** Signed in. Wrong format doesn't use up the question. */
  submitPracticeAnswer: (sb: SupabaseClient, answer: string) =>
    call<PracticeResult>(sb, "submit_practice_answer", { p_answer: answer }),
  /** Signed in. Counts as wrong and shows the answer. */
  skipPracticeQuestion: (sb: SupabaseClient) => call<PracticeResult>(sb, "skip_practice_question"),
  /** Signed in. All-time numbers plus the saved tier setting. */
  practiceStats: (sb: SupabaseClient) => call<PracticeStats>(sb, "practice_stats"),
  /**
   * One row per (topic, tier) answered: finished rated duels plus practice; skips count as attempted.
   * Defaults to the caller. Works signed out for any player id.
   */
  mastery: (sb: SupabaseClient, userId?: string) =>
    call<{ topic: string; tier: number; attempted: number; correct: number }[]>(
      sb,
      "get_mastery",
      userId ? { p_user: userId } : undefined,
    ),
  /** Signed in. Your correct answers so far at each second, 0 to durationSec; null with no run to pace against. */
  sprintPace: (
    sb: SupabaseClient,
    preset: SprintPreset,
    against: SprintPaceAgainst,
    settings: SprintSettings | null = null,
  ) => call<number[] | null>(sb, "sprint_pace", { p_preset: preset, p_against: against, p_settings: settings }),
  /** Signed in. Your own Sprint stats for one preset; null means all runs. */
  sprintStats: (sb: SupabaseClient, preset: SprintPreset | null = null) =>
    call<SprintStatsResult>(sb, "sprint_stats", { p_preset: preset }),
  /** Signed in. Your ended runs, newest first, 20 per page; pass the returned cursor for the next page. */
  sprintRuns: (sb: SupabaseClient, cursor: string | null = null) =>
    call<SprintRunsPage>(sb, "get_sprint_runs", { p_cursor: cursor }),
  /** Signed in. Only questions you've answered or skipped in practice. */
  reportPracticeQuestion: (sb: SupabaseClient, questionId: string, reason: string) =>
    call<void>(sb, "report_practice_question", { p_question: questionId, p_reason: reason }),

  // Early access. join_waitlist and check_access_code rate-limit by IP, so call them
  // from the browser client, never from server code (every visitor would share one IP).
  /** Works signed out. Already on the list is a quiet success. */
  joinWaitlist: (sb: SupabaseClient, email: string) => call<void>(sb, "join_waitlist", { p_email: email }),
  /** Works signed out. True if the code is real and unused. Doesn't use it up. */
  checkAccessCode: (sb: SupabaseClient, code: string) => call<boolean>(sb, "check_access_code", { p_code: code }),
  /** Signed in. Ties the code to this account. False if the code is bad or used. */
  redeemAccessCode: (sb: SupabaseClient, code: string) => call<boolean>(sb, "redeem_access_code", { p_code: code }),
};

/** Turns database error codes into words a player understands. */
export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  const known: Record<string, string> = {
    too_young: "You need to be 13 or older to play.",
    ...USERNAME_MESSAGES,
    needs_rename: "Pick a new username first.",
    no_access: "You need an invite code to play.",
    rename_not_needed: "Your username is fine as it is.",
    profile_exists: "You already have a profile.",
    invalid_code: "That code doesn't match a waiting game.",
    match_full: "That game already has two players.",
    no_questions_for_tier: "Not enough questions loaded yet. Try again soon.",
    // After no_questions_for_tier: "no_question" is part of that code, and the first match wins.
    no_question: "There's no question to answer. Load the next one.",
    in_match: "Finish your match first.",
    not_attempted: "You can only report questions you've answered.",
    invalid_cursor: "Couldn't load more runs. Refresh and try again.",
    invalid_tier: "Pick a tier from 1 to 6.",
    invalid_range: "The lowest tier can't be above the highest.",
    no_profile: "Finish setting up your profile first.",
    not_participant: "You're not in this match.",
    not_signed_in: "Sign in first.",
    invalid_email: "Enter a valid email address.",
    rate_limited: "Too many tries. Wait a few minutes and try again.",
    tagline_not_allowed: "That tagline has a word we don't allow. Try another.",
    tagline_length: "Keep the tagline to 60 characters.",
    invalid_banner: "Pick one of the four banners.",
    invalid_accent: "Pick one of the accents.",
    invalid_preset: "Pick Zetamac or custom.",
    // Pictures and banners. media_* codes come from the browser (lib/media.ts) or the database;
    // the rest are Storage's own messages. Longer codes first: the first match wins.
    media_gif_too_big_avatar: "That GIF is over 4 MB. Pick a smaller one.",
    media_gif_too_big_banner: "That GIF is over 8 MB. Pick a smaller one.",
    media_gif_too_large: "That GIF is over 2048 pixels on a side. Pick a smaller one.",
    media_too_big: "That picture is over 15 MB. Pick a smaller one.",
    "exceeded the maximum allowed size": "That file is too big. Pick a smaller one.",
    media_wrong_type: "Use a JPEG, PNG, WebP or GIF.",
    "mime type": "Use a JPEG, PNG, WebP or GIF.",
    media_unreadable: "Couldn't read that file. Try another.",
    media_blocked: "Too many uploads were turned down today. Try again tomorrow.",
    media_superseded: "A newer upload replaced that one.",
    media_needs_review: "Upload the picture again so it can be checked.",
    media_path_invalid: "Couldn't save that file. Try again.",
    media_missing: "Couldn't save that file. Try again.",
    media_invalid_kind: "Couldn't save that file. Try again.",
    media_upload_failed: "Couldn't upload that file. Try again.",
  };
  for (const [code, text] of Object.entries(known)) if (msg.includes(code)) return text;
  return "Something went wrong. Try again.";
}
