import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type PickerUsageEntry,
  pickerUsageByInstance,
  pickerUsageCountdownAt,
  pickerUsageForSelection,
} from "./ModelPickerUsage.logic";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");

const session = (usedPercent: number, resetsIn: number): ServerProviderUsageWindow => ({
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent,
  resetsAt: at(resetsIn),
  windowDurationMins: 300,
});
const weekly = (usedPercent: number, resetsIn: number, id = "seven_day") =>
  ({
    id,
    kind: "weekly",
    label: "Weekly",
    usedPercent,
    resetsAt: at(resetsIn),
    windowDurationMins: 7 * 24 * 60,
  }) satisfies ServerProviderUsageWindow;

function entry(
  id: string,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  extra: Partial<ServerProviderUsageLimits> = {},
  driverKind = claude,
): PickerUsageEntry {
  return {
    instanceId: ProviderInstanceId.make(id),
    driverKind,
    enabled: true,
    installed: true,
    isAvailable: true,
    snapshot: { usageLimits: { checkedAt: at(-5 * 60_000), windows, ...extra } },
  };
}

const usage = (entries: ReadonlyArray<PickerUsageEntry>, model: string | null = null) =>
  pickerUsageByInstance(entries, NOW, model);

describe("pickerUsageByInstance", () => {
  it("puts first the account whose weekly quota resets soonest, settling near ties by session", () => {
    const result = usage([
      entry("a", [session(10, 4 * HOUR), weekly(40, 3 * DAY)]),
      entry("b", [session(80, 1 * HOUR), weekly(90, 1 * DAY)]),
      entry("c", [session(0, 2 * HOUR), weekly(0, 1 * DAY + 30 * 60_000)]),
      entry("x", [session(10, 1 * HOUR), weekly(10, 2 * HOUR)], {}, codex),
    ]);
    expect(result.get(ProviderInstanceId.make("b"))).toMatchObject({
      priority: "first",
      remainingPercent: 10,
      keyReset: { id: "seven_day", resetsAt: NOW + DAY },
      preferred: null,
    });
    expect(result.get(ProviderInstanceId.make("a"))).toMatchObject({
      priority: "later",
      preferred: { instanceId: "b", resetsAt: NOW + DAY },
    });
    expect(result.get(ProviderInstanceId.make("c"))?.priority).toBe("later");
    // A driver with one account has nothing to compare.
    expect(result.get(ProviderInstanceId.make("x"))?.priority).toBeNull();
  });

  it("never ranks a used-up account first and says when it comes back", () => {
    const result = usage([
      entry("a", [session(100, 2 * HOUR), weekly(50, 1 * DAY)]),
      entry("b", [session(10, 3 * HOUR), weekly(10, 5 * DAY)]),
    ]);
    const exhausted = result.get(ProviderInstanceId.make("a"))!;
    expect(exhausted).toMatchObject({
      exhausted: { returnsAt: NOW + 2 * HOUR },
      priority: "later",
      preferred: { instanceId: "b", resetsAt: NOW + 5 * DAY },
    });
    expect(pickerUsageCountdownAt(exhausted)).toBe(NOW + 2 * HOUR);
    expect(result.get(ProviderInstanceId.make("b"))?.priority).toBe("first");

    const allOut = usage([entry("a", [session(100, 2 * HOUR)]), entry("b", [weekly(100, DAY)])]);
    expect([...allOut.values()].map((item) => item.priority)).toEqual([null, null]);
  });

  it("counts model-scoped windows only for their models", () => {
    const fable = weekly(100, 2 * DAY, "seven_day_fable");
    const scoped = { ...weekly(20, 2 * DAY, "scoped"), modelIds: ["gpt-5.5-mini"] };
    const entries = [
      entry("a", [weekly(30, 1 * DAY), fable, scoped]),
      entry("b", [weekly(30, 3 * DAY)]),
    ];
    expect(usage(entries).get(ProviderInstanceId.make("a"))).toMatchObject({
      exhausted: null,
      remainingPercent: 70,
      priority: "first",
    });
    const forFable = usage(entries, "claude-fable-5");
    expect(forFable.get(ProviderInstanceId.make("a"))).toMatchObject({
      exhausted: { returnsAt: NOW + 2 * DAY },
      priority: "later",
    });
    expect(forFable.get(ProviderInstanceId.make("b"))?.priority).toBe("first");
    expect(usage(entries, "gpt-5.5-mini").get(ProviderInstanceId.make("a"))?.remainingPercent).toBe(
      70,
    );
  });

  it("ranks the selected account for the selected model", () => {
    const a = ProviderInstanceId.make("a");
    const entries = [
      entry("a", [weekly(30, 1 * DAY), weekly(100, 2 * DAY, "seven_day_fable")]),
      entry("b", [weekly(30, 3 * DAY)]),
      entry("c", [weekly(0, 2 * HOUR)]),
    ];
    const fableOnly = [{ slug: "claude-fable-5" }];
    const options = new Map([
      [a, [...fableOnly, { slug: "claude-opus-5" }]],
      [ProviderInstanceId.make("b"), fableOnly],
      [ProviderInstanceId.make("c"), [{ slug: "claude-opus-5" }]],
    ]);
    expect(pickerUsageForSelection(entries, options, a, "claude-fable-5", NOW)).toMatchObject({
      exhausted: { returnsAt: NOW + 2 * DAY },
      priority: "later",
      preferred: { instanceId: "b" },
    });
    // C does not offer Fable, so it only competes once a model it offers is selected.
    expect(pickerUsageForSelection(entries, options, a, "claude-opus-5", NOW)).toMatchObject({
      priority: "later",
      preferred: { instanceId: "c" },
    });
  });

  it("ignores limits it cannot trust", () => {
    const windows = [weekly(10, DAY)];
    const ignored = [
      entry("unavailable", windows, { unavailable: { reason: "probeFailed" } }),
      entry("access", windows, { needsUsageAccess: true }),
      entry("stale", windows, { checkedAt: at(-2 * DAY) }),
      entry("past", [weekly(10, -HOUR)]),
      entry("spend", [{ id: "monthly_spend", kind: "monthly", label: "Spend", usedPercent: 100 }]),
      { ...entry("disabled", windows), enabled: false },
      { ...entry("none", windows), snapshot: {} },
    ];
    expect(usage([...ignored, entry("ok", windows)]).size).toBe(1);
  });

  it("treats instances on one login as one account", () => {
    const shared = { credentialFingerprint: "same" };
    const result = usage([
      entry("a", [weekly(10, DAY)], shared),
      entry("b", [weekly(10, DAY)], shared),
    ]);
    expect([...result.values()].map((item) => item.priority)).toEqual([null, null]);
  });

  it("flags a reset credit that lapses before the next weekly reset", () => {
    const credits = (expiresIn: number) => ({
      resetCredits: {
        availableCount: 2,
        nextExpiresAt: at(5 * DAY),
        options: [
          {
            creditId: "fable",
            label: "Fable",
            description: "Fable reset",
            availableCount: 1,
            expiresAt: at(expiresIn),
          },
        ],
      },
    });
    const soon = usage([entry("a", [weekly(10, 3 * DAY)], credits(2 * DAY))]);
    expect(soon.get(ProviderInstanceId.make("a"))?.resetCredits).toEqual({
      count: 2,
      expiresAt: NOW + 2 * DAY,
      expiresBeforeReset: true,
    });
    const late = usage([entry("a", [weekly(10, 3 * DAY)], credits(6 * DAY))]);
    expect(late.get(ProviderInstanceId.make("a"))?.resetCredits).toMatchObject({
      expiresAt: NOW + 5 * DAY,
      expiresBeforeReset: false,
    });
  });
});
