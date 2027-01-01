import type { ComponentProps, ReactNode } from "react";

/** What's still on its way: a spinner and a word, said to screen readers too. It fades in after
 * a moment, so what loads quickly never flashes it. `page`: a whole page's, centered in the
 * room it will take. */
export function Loading({ label = "Loading…", page = false }: { label?: string; page?: boolean }) {
  return (
    <p className={`loading${page ? " loading-page" : ""}`} role="status">
      <span className="spinner" aria-hidden="true" />
      {label}
    </p>
  );
}

/** A button that's off while what it does is on its way (`busy`), a spinner in place of its text
 * at the same width. `label`: what it's doing, for screen readers. */
export function BusyButton({
  busy,
  label,
  disabled,
  children,
  ...rest
}: { busy: boolean; label: string } & ComponentProps<"button">) {
  return (
    <button type="button" {...rest} disabled={busy || disabled} aria-busy={busy}>
      {busy ? (
        <span className="busy-button">
          <span className="busy-text">{children}</span>
          <span className="spinner" role="status" aria-label={label} />
        </span>
      ) : (
        children
      )}
    </button>
  );
}

/** What's shown while what replaces it loads (a chart kept on screen while its next months or
 * level come): `busy`, it dims, can't be tapped, and has the spinner over it, after the same
 * moment as Loading's. */
export function Updating({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <div className={`updating${busy ? " busy" : ""}`} aria-busy={busy}>
      {children}
      {busy && (
        <span className="updating-spinner" role="status" aria-label="Updating…">
          <span className="spinner" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}
