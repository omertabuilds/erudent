/** Shared class strings. See erudent-design/DESIGN-SYSTEM.md. */

/** Shared button geometry: 44px tall, 8px radius, tokens only. */
export const button =
  "inline-flex h-11 items-center justify-center gap-2.5 px-5 rounded-(--radius-md) text-[15px] font-semibold cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50";
/** The one primary button: text fill. */
export const buttonPrimary = button + " bg-text text-bg hover:bg-text/90 active:bg-text/80";
/** The one secondary button: outlined. */
export const buttonSecondary =
  button + " border border-text-muted/55 text-text hover:border-text disabled:hover:border-text-muted/55";
/** The one card style: raised surface, line border. */
export const card = "rounded-(--radius-lg) border border-line bg-surface-raised p-(--space-6)";

// The customize panel (ProfileBanner) on /play and /u.
/** Legacy name for the secondary button. */
export const secondary = buttonSecondary;
/** Borderless text button. */
export const quiet =
  "inline-flex min-h-11 items-center text-[15px] font-semibold text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text";
export const caption = "text-[13px] leading-[18px] text-ink-muted";

// The auth pages (AuthShell): sign in, onboarding, rename.
/** Mono small caps: field labels, step labels, kickers on the auth pages. */
export const authLabel = "font-mono text-[11px] leading-4 tracking-[0.14em] text-text-muted uppercase";
/** The page heading inside the form. */
export const authTitle = "text-[30px] leading-[34px] font-semibold tracking-[-0.045em] text-balance";
/** Text inputs: 46px, 8px radius, surface fill. */
export const authField =
  "h-[46px] w-full min-w-0 rounded-(--radius-md) border border-text-muted/55 bg-bg/70 px-3.5 text-[15px] leading-normal text-text placeholder:text-text-muted placeholder:opacity-100 hover:border-text-muted aria-invalid:border-accent-text";
/** The primary button at full width (legacy name). */
export const authPrimary = buttonPrimary + " w-full";
/** Small grey note under a field or the form. */
export const authNote = "text-[13px] leading-[18px] text-text-muted";
/** A form-level error. */
export const authError = "text-[14px] leading-5 font-medium text-accent-text";
