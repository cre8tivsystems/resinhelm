import type { PrinterError, PrinterState } from "../shared/api.ts";

export const STATE_NAMES: Record<PrinterState, string> = {
  offline: "Offline",
  not_ready: "Starting up",
  idle: "Idle",
  preparing: "Preparing",
  preheating: "Preheating",
  printing: "Printing",
  pausing: "Pausing",
  paused: "Paused",
  stopping: "Finishing or stopping",
  stopped: "Stopped",
  complete: "Complete",
  transferring: "Receiving a file",
  checking_file: "Checking the file",
  cleaning_or_testing: "Tank cleaning or exposure test",
  error: "Error",
  unknown: "Unknown state",
};

export const ERROR_MESSAGES: Record<PrinterError, string> = {
  file_check_failed: "The file is damaged. Send it to the printer again.",
  file_read_failed: "The printer can't read the file.",
  resolution_mismatch:
    "The file was sliced for another screen resolution. Slice it again for this printer.",
  format_mismatch: "The printer doesn't support this file format.",
  model_mismatch:
    "The file was sliced for another printer model. Slice it again for this printer.",
  unknown: "The printer reported a problem that ResinHelm doesn't recognise.",
};

/** For example "2 h 5 min". */
export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours} h ${minutes % 60} min`;
}

/** Whole percent, rounded down, so that 100% means finished. */
export function formatPercent(part: number): string {
  return `${Math.floor(part * 100)}%`;
}

/** The time, with the date unless it is today. */
export function formatTime(iso: string, now = new Date()): string {
  const time = new Date(iso);
  const today = time.toDateString() === now.toDateString();
  return time.toLocaleString(undefined, {
    dateStyle: today ? undefined : "medium",
    timeStyle: "medium",
  });
}
