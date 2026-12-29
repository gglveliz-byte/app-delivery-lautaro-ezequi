import { describe, expect, it } from "vitest";
import {
  isValidPeriodicity,
  isValidTimeZone,
  localDateInZone,
  localWeekday,
  previousPeriodBounds,
} from "../server/settlements";

const GYE = "America/Guayaquil"; // UTC-05:00 sin horario de verano
const BUE = "America/Argentina/Buenos_Aires"; // UTC-03:00 sin horario de verano

describe("periodos de liquidación con zona horaria (T43)", () => {
  it("valida periodicidades y zonas horarias IANA", () => {
    expect(isValidPeriodicity("daily")).toBe(true);
    expect(isValidPeriodicity("manual")).toBe(true);
    expect(isValidPeriodicity("hourly")).toBe(false);
    expect(isValidTimeZone(GYE)).toBe(true);
    expect(isValidTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });

  it("calcula el día local anterior en la zona configurada, no en UTC", () => {
    // 2026-12-30 02:00 UTC = 2026-12-29 21:00 en Guayaquil → periodo anterior: 28-dic local.
    const lateLocal = previousPeriodBounds("daily", new Date("2026-12-30T02:00:00Z"), GYE);
    expect(lateLocal.start.toISOString()).toBe("2026-12-28T05:00:00.000Z");
    expect(lateLocal.end.toISOString()).toBe("2026-12-29T05:00:00.000Z");

    // 2026-12-30 06:00 UTC = 2026-12-30 01:00 en Guayaquil → periodo anterior: 29-dic local.
    const earlyMorning = previousPeriodBounds("daily", new Date("2026-12-30T06:00:00Z"), GYE);
    expect(earlyMorning.start.toISOString()).toBe("2026-12-29T05:00:00.000Z");
    expect(earlyMorning.end.toISOString()).toBe("2026-12-30T05:00:00.000Z");

    // Mismo instante UTC en Buenos Aires (UTC-03) ya es 29-dic 23:00 → periodo anterior: 28-dic local.
    const buenosAires = previousPeriodBounds("daily", new Date("2026-12-30T02:00:00Z"), BUE);
    expect(buenosAires.start.toISOString()).toBe("2026-12-28T03:00:00.000Z");
    expect(buenosAires.end.toISOString()).toBe("2026-12-29T03:00:00.000Z");
  });

  it("calcula semana anterior de lunes a lunes, bloque quincenal y mes calendario", () => {
    const now = new Date("2026-12-30T15:00:00Z"); // miércoles 10:00 en Guayaquil
    const weekly = previousPeriodBounds("weekly", now, GYE);
    expect(weekly.start.toISOString()).toBe("2026-12-21T05:00:00.000Z");
    expect(weekly.end.toISOString()).toBe("2026-12-28T05:00:00.000Z");
    expect(localWeekday(localDateInZone(new Date(weekly.end.getTime() + 1000), GYE))).toBe(1); // lunes

    const biweekly = previousPeriodBounds("biweekly", now, GYE);
    expect(biweekly.end.getTime() - biweekly.start.getTime()).toBe(14 * 86_400_000);
    expect(biweekly.end.getTime()).toBeLessThanOrEqual(now.getTime());
    expect(now.getTime() - biweekly.end.getTime()).toBeLessThan(14 * 86_400_000);
    expect(localWeekday(localDateInZone(new Date(biweekly.end.getTime() + 1000), GYE))).toBe(1);

    const monthly = previousPeriodBounds("monthly", now, GYE);
    expect(monthly.start.toISOString()).toBe("2026-11-01T05:00:00.000Z");
    expect(monthly.end.toISOString()).toBe("2026-12-01T05:00:00.000Z");
  });

  it("respeta cambios de horario de verano al calcular la medianoche local", () => {
    // Chile cambia su hora el primer domingo de abril: la medianoche local debe seguir siendo 00:00 local.
    const tz = "America/Santiago";
    const hourMinute = (date: Date) => {
      const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(date);
      const read = (type: string) => parts.find((part) => part.type === type)?.value;
      return `${read("hour")}:${read("minute")}`;
    };
    const period = previousPeriodBounds("daily", new Date("2026-04-06T15:00:00Z"), tz);
    // Un minuto después del inicio ya es 00:00 local y un minuto antes del fin es 23:59 local.
    expect(hourMinute(new Date(period.start.getTime() + 60_000))).toBe("00:01");
    expect(hourMinute(new Date(period.end.getTime() - 60_000))).toBe("23:59");
    // El día local del cambio dura 23 h o 25 h, nunca un valor arbitrario.
    const hours = (period.end.getTime() - period.start.getTime()) / 3_600_000;
    expect([23, 24, 25]).toContain(hours);
  });
});
