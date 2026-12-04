import type { ProviderInstanceId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg, part, plural, useMessages } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { m, type MessageResolver } from "../../i18n/messages";
import { cn } from "~/lib/utils";
import { formatCompactDuration } from "../../timestampFormat";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  type PickerInstanceUsage,
  type PickerUsageEntry,
  pickerUsageCountdownAt,
  pickerUsageForSelection,
} from "./ModelPickerUsage.logic";

export type PickerUsageTone = "priority" | "exhausted" | "warning" | "neutral";

export const PICKER_USAGE_TEXT_CLASS: Record<PickerUsageTone, string> = {
  priority: "text-success-foreground",
  exhausted: "text-destructive-foreground",
  warning: "text-warning-foreground",
  neutral: "text-muted-foreground",
};

export const PICKER_USAGE_DOT_CLASS: Record<PickerUsageTone, string> = {
  priority: "bg-success",
  exhausted: "bg-destructive",
  warning: "bg-warning",
  neutral: "bg-muted-foreground/50",
};

/** Read through the minute tick, so countdowns move while the picker is open. */
export function usePickerNow(): number {
  return Date.parse(`${useNowMinute()}:00.000Z`);
}

export function pickerUsageTone(usage: PickerInstanceUsage): PickerUsageTone {
  if (usage.exhausted) return "exhausted";
  return usage.priority === "first" ? "priority" : "neutral";
}

/** "62% · 2h": what is left and when the countdown that matters ends. */
export function pickerUsageChipLabel(
  usage: PickerInstanceUsage,
  now: number,
  resolve: MessageResolver = m,
): string {
  const percent = usage.remainingPercent;
  const countdownAt = pickerUsageCountdownAt(usage);
  if (countdownAt === null) return resolve(msg`${{ percent }}%`);
  const duration = formatCompactDuration(countdownAt - now, resolve);
  return resolve(
    msg({
      context: "percent of usage left, then time until reset",
    })`${{ percent }}% · ${{ duration }}`,
  );
}

export function pickerUsageCountdownLabel(
  usage: PickerInstanceUsage,
  now: number,
  resolve: MessageResolver = m,
): string | null {
  const countdownAt = pickerUsageCountdownAt(usage);
  return countdownAt === null ? null : formatCompactDuration(countdownAt - now, resolve);
}

function resetCreditsText(
  credits: NonNullable<PickerInstanceUsage["resetCredits"]>,
  now: number,
  resolve: MessageResolver,
): string {
  const count = credits.count;
  if (credits.expiresAt === null) {
    return resolve(
      msg`${plural(
        { count },
        {
          one: part`${{ count }} reset credit banked`,
          other: part`${{ count }} reset credits banked`,
        },
      )}`,
    );
  }
  const duration = formatDuration(credits.expiresAt - now, resolve);
  return credits.expiresBeforeReset
    ? resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} reset credit expires in ${{ duration }}, before the weekly reset`,
            other: part`${{ count }} reset credits, next expires in ${{ duration }}, before the weekly reset`,
          },
        )}`,
      )
    : resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} reset credit expires in ${{ duration }}`,
            other: part`${{ count }} reset credits, next expires in ${{ duration }}`,
          },
        )}`,
      );
}

/** The parts of an account's usage line, in reading order. */
function pickerUsageSegments(
  usage: PickerInstanceUsage,
  now: number,
  nameOf: (instanceId: ProviderInstanceId) => string,
  resolve: MessageResolver = m,
): ReadonlyArray<{ readonly text: string; readonly tone: PickerUsageTone }> {
  const segments: Array<{ text: string; tone: PickerUsageTone }> = [];
  const returnsAt = usage.exhausted?.returnsAt ?? null;
  segments.push(
    usage.exhausted
      ? {
          text:
            returnsAt === null
              ? resolve(msg("Out of usage"))
              : resolve(
                  msg`Out of usage · back in ${{ duration: formatDuration(returnsAt - now, resolve) }}`,
                ),
          tone: "exhausted",
        }
      : {
          text: resolve(msg`${{ remaining: usage.remainingPercent }}% left`),
          tone: pickerUsageTone(usage),
        },
  );
  for (const window of usage.windows) {
    if (window.resetsAt === null) continue;
    segments.push({
      text: resolve(
        msg`${{ window: window.label }} resets in ${{ duration: formatDuration(window.resetsAt - now, resolve) }}`,
      ),
      tone: "neutral",
    });
  }
  const credits = usage.resetCredits;
  if (credits) {
    segments.push({
      text: resetCreditsText(credits, now, resolve),
      tone: credits.expiresBeforeReset ? "warning" : "neutral",
    });
  }
  if (usage.priority === "first") {
    segments.push({ text: resolve(msg("Use this one first")), tone: "priority" });
  } else if (usage.preferred !== null) {
    const name = nameOf(usage.preferred.instanceId);
    const duration = formatDuration(usage.preferred.resetsAt - now, resolve);
    segments.push({
      text: resolve(msg`Use ${{ name }} first: its quota resets in ${{ duration }}`),
      tone: "warning",
    });
  }
  return segments;
}

export function pickerUsageText(...args: Parameters<typeof pickerUsageSegments>): string {
  return pickerUsageSegments(...args)
    .map((segment) => segment.text)
    .join(" · ");
}

/** The selected account's usage, above its models. */
export function ModelPickerUsageSummary(props: {
  readonly usage: PickerInstanceUsage;
  readonly now: number;
  readonly nameOf: (instanceId: ProviderInstanceId) => string;
}) {
  const messages = useMessages();
  const segments = pickerUsageSegments(props.usage, props.now, props.nameOf, messages);
  return (
    <p
      data-model-picker-usage-summary
      className="flex shrink-0 flex-wrap gap-x-1.5 border-b border-border/70 px-3 py-1.5 text-xs leading-4"
    >
      {segments.map((segment) => (
        <span
          key={segment.text}
          className={cn(
            PICKER_USAGE_TEXT_CLASS[segment.tone],
            "not-last:after:ms-1.5 not-last:after:text-muted-foreground/60 not-last:after:content-['·']",
          )}
        >
          {segment.text}
        </span>
      ))}
    </p>
  );
}

/**
 * Beside the composer's provider icon: green when this account should be spent first, amber
 * when another account of the same provider should be. Nothing with a single account or no data.
 */
export function PickerUsageDot(props: {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly entries: ReadonlyArray<PickerUsageEntry & { readonly displayName: string }>;
  readonly modelOptionsByInstance: ReadonlyMap<
    ProviderInstanceId,
    ReadonlyArray<{ readonly slug: string }>
  >;
}) {
  const messages = useMessages();
  const now = usePickerNow();
  const usage = pickerUsageForSelection(
    props.entries,
    props.modelOptionsByInstance,
    props.instanceId,
    props.model,
    now,
  );
  if (!usage || usage.priority === null) return null;
  const nameOf = (instanceId: ProviderInstanceId) =>
    props.entries.find((entry) => entry.instanceId === instanceId)?.displayName ?? instanceId;
  const label = pickerUsageText(usage, now, nameOf, messages);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-model-picker-usage-dot={usage.priority}
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            PICKER_USAGE_DOT_CLASS[usage.priority === "first" ? "priority" : "warning"],
          )}
        />
      }
      label={label}
    />
  );
}
