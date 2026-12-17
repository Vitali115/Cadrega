/**
 * Who opens the welcome (OnboardingSheet.tsx) for a control drawn far from it: Settings' «Benvenuto»,
 * the new chat's «Collega un provider». The app's window opens its own sheet (App.tsx); in the native
 * shell the page asks the shell for the overlay (main.tsx: `overlay.open`, kind «onboarding»). None in
 * a page that has neither: the control falls back to Settings › Provider, or is not drawn.
 */
export interface OnboardingOpenOptions {
  /** The provider the person named («Ho ChatGPT»): the welcome opens on it. */
  provider?: string;
  /** Asked for, not the first run's own: it closes with ×, Escape or a press beside it. */
  manual?: boolean;
}

let opener: ((options?: OnboardingOpenOptions) => void) | undefined;

export function setOnboardingOpener(open: (options?: OnboardingOpenOptions) => void) {
  opener = open;
  return () => {
    if (opener === open) opener = undefined;
  };
}

export function onboardingOpener() {
  return opener;
}
