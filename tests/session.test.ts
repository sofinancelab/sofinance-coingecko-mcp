import { describe, expect, it } from "vitest";
import { classifySession, nextTransition, nyLocalToUtc, sessionSnapshot } from "../src/engine/session.js";

describe("NYSE session clock", () => {
  it("converts New York wall time through winter and summer", () => {
    expect(nyLocalToUtc(2026, 12, 3, 10, 0).toISOString()).toBe("2026-12-03T15:00:00.000Z");
    expect(nyLocalToUtc(2026, 7, 15, 10, 0).toISOString()).toBe("2026-07-15T14:00:00.000Z");
  });

  it("classifies regular, extended, weekday overnight, and weekend closes", () => {
    expect(classifySession(new Date("2026-12-03T15:00:00.000Z"))).toBe("regular");
    expect(classifySession(new Date("2026-12-03T14:30:00.000Z"))).toBe("regular");
    expect(classifySession(new Date("2026-12-03T13:59:00.000Z"))).toBe("extended");
    expect(classifySession(new Date("2026-12-03T21:30:00.000Z"))).toBe("extended");
    expect(classifySession(new Date("2026-12-04T21:00:00.000Z"))).toBe("extended");
    expect(classifySession(new Date("2026-12-04T09:00:00.000Z"))).toBe("extended");
    // Thursday 20:25 ET is a weekday overnight close, not the weekend.
    expect(classifySession(new Date("2026-12-04T01:25:00.000Z"))).toBe("overnight_closed");
    expect(classifySession(new Date("2026-12-04T08:59:00.000Z"))).toBe("overnight_closed");
    expect(classifySession(new Date("2026-12-03T02:00:00.000Z"))).toBe("overnight_closed");
    expect(classifySession(new Date("2026-12-05T15:00:00.000Z"))).toBe("weekend_closed");
    expect(classifySession(new Date("2026-12-06T15:00:00.000Z"))).toBe("weekend_closed");
    expect(classifySession(new Date("2026-07-15T14:00:00.000Z"))).toBe("regular");
    expect(classifySession(new Date("2026-07-15T13:00:00.000Z"))).toBe("extended");
  });

  it("names the next boundary", () => {
    const thursday = nextTransition(new Date("2026-12-03T15:00:00.000Z"));
    expect(thursday).toMatchObject({ at: "2026-12-03T21:00:00.000Z", session: "extended" });

    const fridayNight = nextTransition(new Date("2026-12-05T02:00:00.000Z"));
    expect(fridayNight).toMatchObject({ at: "2026-12-07T09:00:00.000Z", session: "extended" });

    const thursdayOvernight = nextTransition(new Date("2026-12-04T01:25:00.000Z"));
    expect(thursdayOvernight).toMatchObject({ at: "2026-12-04T09:00:00.000Z", session: "extended" });
  });

  it("returns schedule context", () => {
    const snap = sessionSnapshot(new Date("2026-12-03T15:00:00.000Z"));
    expect(snap.timezone).toBe("America/New_York");
    expect(snap.session).toBe("regular");
    expect(snap.schedule.regular).toContain("09:30");
    expect(snap.schedule.overnight_closed).toContain("20:00");
    expect(snap.schedule.weekend_closed).toContain("Sat");
    expect(snap.holidayNote.length).toBeGreaterThan(10);
  });
});
