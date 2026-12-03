/**
 * The Σ mark: four even strokes, the line under the sum in the red accent.
 * Takes the text color, so it follows the theme. Decorative: the name "Erudent" is always beside it or in the link's label.
 * `size` is the height; the mark is 56:68.
 */
export default function Mark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="32 26 56 68"
      width={Math.round((size * 56) / 68)}
      height={size}
      className={className}
      style={{ flex: "none" }}
    >
      <path fill="currentColor" d="M32 26H88V35H32Z M32 35H45.5L70 60H56.5Z M56.5 60H70L45.5 85H32Z" />
      <path fill="var(--accent)" d="M32 85H88V94H32Z" />
    </svg>
  );
}
