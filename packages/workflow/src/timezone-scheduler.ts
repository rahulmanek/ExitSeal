/**
 * Converts a departure date + HH:mm local cutoff time in an employee's IANA timezone
 * (e.g. "America/New_York", "Europe/Dublin") into an exact UTC Date, respecting DST.
 * Calendar date strings ("YYYY-MM-DD" or UTC midnight "YYYY-MM-DDT00:00:00(.000)?Z")
 * preserve the intended wall-clock calendar date in the target timezone.
 */
export function computeLocalCutoffUtc(params: {
  dateIsoOrDate: Date | string;
  cutoffLocalTime: string; // "09:00"
  timezone: string;
}): Date {
  const [hhStr = "09", mmStr = "00"] = params.cutoffLocalTime.split(":");
  const targetHour = Number(hhStr);
  const targetMinute = Number(mmStr);

  if (
    !Number.isInteger(targetHour) ||
    !Number.isInteger(targetMinute) ||
    targetHour < 0 ||
    targetHour > 23 ||
    targetMinute < 0 ||
    targetMinute > 59
  ) {
    throw new Error(`Invalid cutoffLocalTime: ${params.cutoffLocalTime}`);
  }

  const tz = params.timezone || "UTC";

  let year: number;
  let month: number;
  let day: number;

  if (typeof params.dateIsoOrDate === "string") {
    const calendarMatch = params.dateIsoOrDate
      .trim()
      .match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/);
    if (calendarMatch) {
      year = Number(calendarMatch[1]);
      month = Number(calendarMatch[2]);
      day = Number(calendarMatch[3]);
    } else {
      const parsed = new Date(params.dateIsoOrDate);
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(parsed);
      year = Number(parts.find((p) => p.type === "year")?.value);
      month = Number(parts.find((p) => p.type === "month")?.value);
      day = Number(parts.find((p) => p.type === "day")?.value);
    }
  } else {
    const iso = params.dateIsoOrDate.toISOString();
    if (iso.endsWith("T00:00:00.000Z")) {
      year = params.dateIsoOrDate.getUTCFullYear();
      month = params.dateIsoOrDate.getUTCMonth() + 1;
      day = params.dateIsoOrDate.getUTCDate();
    } else {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(params.dateIsoOrDate);
      year = Number(parts.find((p) => p.type === "year")?.value);
      month = Number(parts.find((p) => p.type === "month")?.value);
      day = Number(parts.find((p) => p.type === "day")?.value);
    }
  }

  // Initial UTC guess matching wall clock, then refine using Intl offset delta
  let candidateUtcMs = Date.UTC(year, month - 1, day, targetHour, targetMinute, 0);

  for (let i = 0; i < 2; i++) {
    const rendered = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(candidateUtcMs));

    const rYear = Number(rendered.find((p) => p.type === "year")?.value);
    const rMonth = Number(rendered.find((p) => p.type === "month")?.value);
    const rDay = Number(rendered.find((p) => p.type === "day")?.value);
    let rHour = Number(rendered.find((p) => p.type === "hour")?.value);
    if (rHour === 24) rHour = 0;
    const rMin = Number(rendered.find((p) => p.type === "minute")?.value);

    const actualLocalAsUtc = Date.UTC(rYear, rMonth - 1, rDay, rHour, rMin, 0);
    const desiredLocalAsUtc = Date.UTC(year, month - 1, day, targetHour, targetMinute, 0);
    const delta = desiredLocalAsUtc - actualLocalAsUtc;
    if (delta === 0) break;
    candidateUtcMs += delta;
  }

  return new Date(candidateUtcMs);
}
