import { describe, expect, test } from "bun:test";
import { addDays, fromServiceTime, toServiceMinutes, toServiceTime } from "./time";

const PARIS = "Europe/Paris";

describe("toServiceTime", () => {
  test("a winter afternoon in Paris is one hour ahead of UTC", () => {
    expect(toServiceTime(Date.UTC(2026, 10, 15, 16, 30), PARIS)).toEqual({
      date: "2026-11-15",
      minutes: 17 * 60 + 30,
    });
  });

  test("a summer evening can already be tomorrow there", () => {
    expect(toServiceTime(Date.UTC(2026, 6, 14, 22, 30), PARIS)).toEqual({
      date: "2026-07-15",
      minutes: 30,
    });
  });

  test("midnight is minute zero, not 24:00", () => {
    expect(toServiceTime(Date.UTC(2026, 0, 9, 23, 0), PARIS).minutes).toBe(0);
  });
});

describe("fromServiceTime", () => {
  test("is the inverse, winter and summer", () => {
    for (const ms of [Date.UTC(2026, 10, 15, 16, 30), Date.UTC(2026, 6, 14, 22, 30)]) {
      const s = toServiceTime(ms, PARIS);
      expect(fromServiceTime(s.date, s.minutes, PARIS)).toBe(ms);
    }
  });

  test("runs past midnight belong to the service day before", () => {
    expect(fromServiceTime("2026-11-15", 25 * 60 + 10, PARIS)).toBe(Date.UTC(2026, 10, 16, 0, 10));
  });

  test("the morning after the clocks go forward is still right", () => {
    // 29 March 2026: 02:00 becomes 03:00 in Paris. 08:00 that day is 06:00 UTC.
    expect(fromServiceTime("2026-03-29", 8 * 60, PARIS)).toBe(Date.UTC(2026, 2, 29, 6, 0));
    // Minutes count from twelve hours before noon, as GTFS has it: that day, 23:00 the day before.
    expect(fromServiceTime("2026-03-29", 60, PARIS)).toBe(Date.UTC(2026, 2, 28, 23, 0));
  });

  test("a night the clocks change does not move the runs of the evening before", () => {
    // 27:30 on Saturday is 90 minutes after 26:00, whatever the clocks showed in between.
    const spring = fromServiceTime("2026-03-28", 27 * 60 + 30, PARIS);
    expect(spring).toBe(Date.UTC(2026, 2, 29, 2, 30));
    expect(toServiceTime(spring, PARIS)).toEqual({ date: "2026-03-29", minutes: 4 * 60 + 30 });
    const autumn = fromServiceTime("2026-10-24", 27 * 60 + 30, PARIS);
    expect(autumn).toBe(Date.UTC(2026, 9, 25, 1, 30));
    expect(toServiceTime(autumn, PARIS)).toEqual({ date: "2026-10-25", minutes: 2 * 60 + 30 });
  });

  test("other zones", () => {
    expect(fromServiceTime("2026-11-15", 9 * 60, "America/New_York")).toBe(
      Date.UTC(2026, 10, 15, 14, 0),
    );
  });
});

describe("toServiceMinutes", () => {
  test("a moment on its own day, and on the timetable of the day before", () => {
    const ms = Date.UTC(2026, 10, 16, 0, 10);
    expect(toServiceMinutes("2026-11-16", ms, PARIS)).toBe(70);
    expect(toServiceMinutes("2026-11-15", ms, PARIS)).toBe(25 * 60 + 10);
    expect(toServiceMinutes("2026-11-16", ms + 59_999, PARIS)).toBe(70);
  });

  test("is the inverse of fromServiceTime on the nights the clocks change too", () => {
    for (const date of ["2026-03-28", "2026-03-29", "2026-10-24", "2026-10-25"])
      for (let minutes = 0; minutes < 30 * 60; minutes += 30)
        expect(toServiceMinutes(date, fromServiceTime(date, minutes, PARIS), PARIS)).toBe(minutes);
  });
});

describe("addDays", () => {
  test("crosses months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-11-15", 0)).toBe("2026-11-15");
  });
});
