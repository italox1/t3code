import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY_MINS = 24 * 60;
/** Older readings say too little about what is left now to rank accounts on. */
const STALE_AFTER_MS = 24 * HOUR;
/** Long windows resetting this close together are a tie, settled by the session reset. */
const RESET_TIE_MS = HOUR;
// Claude's model-scoped weekly allowances (such as Fable-only) carry no modelIds; their id names
// the model. Mirrors windowLimitsModel in apps/server/src/provider/claudeUsageLimits.ts.
const CLAUDE_SCOPED_WINDOW_PREFIX = "seven_day_";

export interface PickerUsageEntry {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly enabled: boolean;
  readonly installed: boolean;
  readonly isAvailable: boolean;
  readonly snapshot: { readonly usageLimits?: ServerProviderUsageLimits | undefined };
}

export interface PickerUsageWindow {
  readonly id: string;
  readonly label: string;
  readonly remainingPercent: number;
  readonly exhausted: boolean;
  /** Epoch ms, or null when the provider did not say. */
  readonly resetsAt: number | null;
  /** Weekly or longer: quota left in it is lost at its reset. */
  readonly long: boolean;
}

export interface PickerInstanceUsage {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  /** The tightest applicable window. */
  readonly remainingPercent: number;
  /** Applicable windows, soonest reset first. */
  readonly windows: ReadonlyArray<PickerUsageWindow>;
  /** Set while a window is used up; `returnsAt` is when every used-up window has reset. */
  readonly exhausted: { readonly returnsAt: number | null } | null;
  /** The reset that loses unused quota soonest: a long window when one has quota, else a session. */
  readonly keyReset: PickerUsageWindow | null;
  readonly resetCredits: {
    readonly count: number;
    readonly expiresAt: number | null;
    /** The credit lapses before the next weekly reset would make it unnecessary. */
    readonly expiresBeforeReset: boolean;
  } | null;
  /**
   * Among two or more accounts of the same driver: `first` is the one to spend before its quota
   * resets, `later` the rest. Null when there is nothing to compare.
   */
  readonly priority: "first" | "later" | null;
  /** For a `later` account: the one to spend first, and when its quota resets. */
  readonly preferred: { readonly instanceId: ProviderInstanceId; readonly resetsAt: number } | null;
}

function windowAppliesTo(
  driverKind: ProviderDriverKind,
  window: ServerProviderUsageWindow,
  model: string | null,
): boolean {
  if (window.modelIds !== undefined && (model === null || !window.modelIds.includes(model))) {
    return false;
  }
  if (
    window.providerIds !== undefined &&
    (model === null || !window.providerIds.includes(model.split("/")[0] ?? ""))
  ) {
    return false;
  }
  if (driverKind === "claudeAgent" && window.id.startsWith(CLAUDE_SCOPED_WINDOW_PREFIX)) {
    const scope = window.id.slice(CLAUDE_SCOPED_WINDOW_PREFIX.length);
    return (
      model !== null &&
      model
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .includes(scope)
    );
  }
  return true;
}

function parseTime(value: string | undefined): number | null {
  if (value === undefined) return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

function earliest(values: ReadonlyArray<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? Math.min(...known) : null;
}

function usableLimits(entry: PickerUsageEntry, now: number): ServerProviderUsageLimits | null {
  const limits = entry.snapshot.usageLimits;
  if (!entry.enabled || !entry.installed || !entry.isAvailable || !limits) return null;
  if (limits.unavailable !== undefined || limits.needsUsageAccess === true) return null;
  const checkedAt = parseTime(limits.checkedAt);
  if (checkedAt === null || now - checkedAt > STALE_AFTER_MS) return null;
  return limits;
}

function instanceUsage(
  entry: PickerUsageEntry,
  now: number,
  model: string | null,
): Omit<PickerInstanceUsage, "priority" | "preferred"> | null {
  const limits = usableLimits(entry, now);
  if (!limits) return null;
  const windows: PickerUsageWindow[] = [];
  for (const window of limits.windows) {
    // Spend caps and credit balances have no rolling duration; they gate overage, not the plan.
    if (window.windowDurationMins === undefined) continue;
    if (!windowAppliesTo(entry.driverKind, window, model)) continue;
    const resetsAt = parseTime(window.resetsAt);
    // A window past its reset was refilled after this reading, so its numbers are stale.
    if (resetsAt !== null && resetsAt <= now) continue;
    windows.push({
      id: window.id,
      label: window.label,
      remainingPercent: remainingPercent(window),
      exhausted: window.usedPercent >= 100,
      resetsAt,
      long: window.windowDurationMins >= DAY_MINS,
    });
  }
  if (windows.length === 0) return null;
  windows.sort(
    (left, right) =>
      (left.resetsAt ?? Number.POSITIVE_INFINITY) - (right.resetsAt ?? Number.POSITIVE_INFINITY),
  );
  const exhaustedWindows = windows.filter((window) => window.exhausted);
  const withQuota = windows.filter((window) => !window.exhausted && window.resetsAt !== null);
  const keyReset =
    withQuota.find((window) => window.long) ?? withQuota.find((window) => !window.long) ?? null;
  const credits = limits.resetCredits;
  const creditExpiry =
    credits && credits.availableCount > 0
      ? earliest(
          [
            credits.nextExpiresAt,
            ...(credits.options ?? [])
              .filter((option) => option.availableCount > 0)
              .map((option) => option.expiresAt),
          ]
            .map(parseTime)
            .filter((at) => at === null || at > now),
        )
      : null;
  const nextLongReset = earliest(windows.filter((window) => window.long).map((w) => w.resetsAt));
  return {
    instanceId: entry.instanceId,
    driverKind: entry.driverKind,
    remainingPercent: Math.min(...windows.map((window) => window.remainingPercent)),
    windows,
    exhausted:
      exhaustedWindows.length === 0
        ? null
        : {
            returnsAt: exhaustedWindows.some((window) => window.resetsAt === null)
              ? null
              : Math.max(...exhaustedWindows.map((window) => window.resetsAt ?? 0)),
          },
    keyReset,
    resetCredits:
      credits && credits.availableCount > 0
        ? {
            count: credits.availableCount,
            expiresAt: creditExpiry,
            expiresBeforeReset:
              creditExpiry !== null && nextLongReset !== null && creditExpiry < nextLongReset,
          }
        : null,
  };
}

type RankedUsage = NonNullable<ReturnType<typeof instanceUsage>>;

function soonestReset(usage: RankedUsage, long: boolean): number {
  return (
    usage.windows.find((window) => window.long === long && !window.exhausted)?.resetsAt ??
    Number.POSITIVE_INFINITY
  );
}

/** Negative when `left` should be spent first. */
function compareUrgency(left: RankedUsage, right: RankedUsage): number {
  const [leftLong, rightLong] = [soonestReset(left, true), soonestReset(right, true)];
  const longTie =
    leftLong === rightLong ||
    (Number.isFinite(leftLong) &&
      Number.isFinite(rightLong) &&
      Math.abs(leftLong - rightLong) <= RESET_TIE_MS);
  if (!longTie) return leftLong < rightLong ? -1 : 1;
  const [leftSession, rightSession] = [soonestReset(left, false), soonestReset(right, false)];
  if (leftSession !== rightSession) return leftSession < rightSession ? -1 : 1;
  if (leftLong !== rightLong) return leftLong < rightLong ? -1 : 1;
  // Equally urgent: the one with less left runs out first.
  return left.remainingPercent - right.remainingPercent;
}

/**
 * Usage for each instance with readable limits, ranked within its driver. With a `model`, only
 * windows that limit that model count, and the caller passes the instances that offer it.
 */
export function pickerUsageByInstance(
  entries: ReadonlyArray<PickerUsageEntry>,
  now: number,
  model: string | null = null,
): ReadonlyMap<ProviderInstanceId, PickerInstanceUsage> {
  const byDriver = new Map<ProviderDriverKind, Array<{ usage: RankedUsage; account: string }>>();
  for (const entry of entries) {
    const usage = instanceUsage(entry, now, model);
    if (!usage) continue;
    const account = entry.snapshot.usageLimits?.credentialFingerprint ?? entry.instanceId;
    const group = byDriver.get(entry.driverKind) ?? [];
    group.push({ usage, account });
    byDriver.set(entry.driverKind, group);
  }
  const result = new Map<ProviderInstanceId, PickerInstanceUsage>();
  for (const group of byDriver.values()) {
    const accounts = new Set(group.map((member) => member.account));
    const candidates = group.filter(
      (member) => member.usage.exhausted === null && member.usage.keyReset !== null,
    );
    const first =
      accounts.size < 2
        ? undefined
        : candidates.reduce<(typeof candidates)[number] | undefined>(
            (best, member) =>
              best === undefined || compareUrgency(member.usage, best.usage) < 0 ? member : best,
            undefined,
          );
    // Candidates all have a key reset with a time.
    const preferred = first
      ? { instanceId: first.usage.instanceId, resetsAt: first.usage.keyReset?.resetsAt ?? now }
      : null;
    for (const member of group) {
      const isFirst = first !== undefined && member.account === first.account;
      result.set(member.usage.instanceId, {
        ...member.usage,
        priority: first === undefined ? null : isFirst ? "first" : "later",
        preferred: isFirst ? null : preferred,
      });
    }
  }
  return result;
}

/**
 * Usage of `instanceId` for its selected `model`: ranked against the instances that also offer
 * that model, so windows that limit only that model (such as Claude's Fable-only weekly) count.
 */
export function pickerUsageForSelection(
  entries: ReadonlyArray<PickerUsageEntry>,
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<{ readonly slug: string }>>,
  instanceId: ProviderInstanceId,
  model: string,
  now: number,
): PickerInstanceUsage | undefined {
  if (model === "") return pickerUsageByInstance(entries, now).get(instanceId);
  const offering = entries.filter(
    (entry) =>
      entry.instanceId === instanceId ||
      (modelOptionsByInstance.get(entry.instanceId) ?? []).some((option) => option.slug === model),
  );
  return pickerUsageByInstance(offering, now, model).get(instanceId);
}

/** When the countdown shown for an instance ends: its return when used up, else its key reset. */
export function pickerUsageCountdownAt(usage: PickerInstanceUsage): number | null {
  return usage.exhausted ? usage.exhausted.returnsAt : (usage.keyReset?.resetsAt ?? null);
}
