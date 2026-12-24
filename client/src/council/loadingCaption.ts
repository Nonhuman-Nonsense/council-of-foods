import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * How long the spinner shows alone. A wait that ends sooner needs no words,
 * and a caption that came and went in a second would only flicker.
 */
export const LOADING_CAPTION_DELAY_MS = 3_000;

/** How long the visitor waits before the spinner admits it is slow. */
export const LOADING_SLOW_MS = 10_000;

/** The server's last word on a generation it is retrying, timed on this client's clock. */
export type GenerationRetry = {
  /** "busy": the provider is over capacity. "error": it failed or did not answer. */
  reason: "busy" | "error";
  /** `Date.now()` when the next attempt starts. */
  retryAt: number;
};

export type LoadingCaption =
  | { kind: "slow" }
  | { kind: "retryIn"; reason: GenerationRetry["reason"]; seconds: number }
  | { kind: "retrying" };

/**
 * What the spinner says after the visitor has waited `loadingForMs`.
 *
 * A known retry outranks the generic "slow" copy, because it says something
 * the visitor can act on (wait a few seconds). Once its moment has passed the
 * attempt is under way, so the countdown gives way to "trying again" until the
 * server says how it went.
 */
export function loadingCaption(
  loadingForMs: number,
  retry: GenerationRetry | null,
  now: number,
): LoadingCaption | null {
  if (loadingForMs < LOADING_CAPTION_DELAY_MS) return null;
  if (retry) {
    const remainingMs = retry.retryAt - now;
    return remainingMs > 0
      ? { kind: "retryIn", reason: retry.reason, seconds: Math.ceil(remainingMs / 1000) }
      : { kind: "retrying" };
  }
  return loadingForMs >= LOADING_SLOW_MS ? { kind: "slow" } : null;
}

/**
 * The caption for the council's loading spinner, ticking once a second while
 * `loading` holds. Null when there is nothing to say.
 */
export function useLoadingCaption(loading: boolean, retry: GenerationRetry | null): string | null {
  const { t } = useTranslation();
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!loading) {
      setSince(null);
      return;
    }
    const start = Date.now();
    setSince(start);
    setNow(start);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [loading]);

  if (!loading || since == null) return null;
  const caption = loadingCaption(now - since, retry, now);
  switch (caption?.kind) {
    case undefined:
      return null;
    case "slow":
      return t("loading.slow");
    case "retrying":
      return t("loading.retrying");
    case "retryIn":
      return caption.reason === "busy"
        ? t("loading.busyRetryIn", { seconds: caption.seconds })
        : t("loading.errorRetryIn", { seconds: caption.seconds });
  }
}
