// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  LOADING_CAPTION_DELAY_MS,
  LOADING_SLOW_MS,
  loadingCaption,
  type GenerationRetry,
  type LoadingCaption,
} from "@council/loadingCaption";

const NOW = 1_000_000;
const retryIn = (ms: number, reason: GenerationRetry["reason"] = "busy"): GenerationRetry =>
  ({ reason, retryAt: NOW + ms });

describe("loadingCaption", () => {
  it.each<[string, number, GenerationRetry | null, LoadingCaption | null]>([
    ["says nothing during a short wait", LOADING_CAPTION_DELAY_MS - 1, null, null],
    ["hides even a known retry during a short wait", LOADING_CAPTION_DELAY_MS - 1, retryIn(5_000), null],
    ["says nothing before the wait counts as slow", LOADING_SLOW_MS - 1, null, null],
    ["says the wait is slow once it is", LOADING_SLOW_MS, null, { kind: "slow" }],
    ["counts down to a busy provider's retry", LOADING_CAPTION_DELAY_MS, retryIn(4_200), { kind: "retryIn", reason: "busy", seconds: 5 }],
    ["names a failed provider apart from a busy one", LOADING_SLOW_MS, retryIn(1_000, "error"), { kind: "retryIn", reason: "error", seconds: 1 }],
    ["says it is trying again once the retry is due", LOADING_SLOW_MS, retryIn(0), { kind: "retrying" }],
  ])("%s", (_name, loadingForMs, retry, expected) => {
    expect(loadingCaption(loadingForMs, retry, NOW)).toEqual(expected);
  });
});
