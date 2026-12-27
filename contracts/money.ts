// Importes en centavos y cantidades en milésimas, sin aritmética binaria sobre dinero.
// Las columnas `numeric` de PostgreSQL llegan como strings; acá se convierten antes de operar.
export type DecimalInput = string | number;

/** Convierte un decimal a entero escalado con redondeo half-up (0.5 sube). */
export function decimalToScaled(value: DecimalInput, scale: number): number {
  const raw = typeof value === "number" ? value.toFixed(scale + 1) : String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) throw new RangeError("Importe decimal inválido");
  const whole = Number(match[2]);
  if (!Number.isSafeInteger(whole)) throw new RangeError("Importe demasiado grande");
  const fraction = (match[3] ?? "").padEnd(scale + 1, "0");
  const kept = fraction.slice(0, scale);
  let scaled = whole * 10 ** scale + (kept ? Number(kept) : 0);
  if (Number(fraction[scale] ?? "0") >= 5) scaled += 1;
  if (!Number.isSafeInteger(scaled)) throw new RangeError("Importe demasiado grande");
  return match[1] === "-" ? -scaled : scaled;
}

export function moneyToCents(value: DecimalInput): number {
  return decimalToScaled(value, 2);
}

export function quantityToMillis(value: DecimalInput): number {
  return decimalToScaled(value, 3);
}

/** Importe de una línea (precio unitario × cantidad) redondeado a centavos una sola vez. */
export function lineTotalCents(price: DecimalInput, quantity: DecimalInput): number {
  const priceCents = moneyToCents(price);
  const quantityMillis = quantityToMillis(quantity);
  if (priceCents < 0 || quantityMillis <= 0) throw new RangeError("Precio o cantidad inválidos");
  const rounded = (BigInt(priceCents) * BigInt(quantityMillis) + 500n) / 1000n;
  const result = Number(rounded);
  if (!Number.isSafeInteger(result)) throw new RangeError("Importe de línea demasiado grande");
  return result;
}

/** Cantidad (en kg) que corresponde a un importe en dólares, redondeada a 3 decimales. */
export function quantityForAmount(amount: DecimalInput, price: DecimalInput): number {
  const amountCents = moneyToCents(amount);
  const priceCents = moneyToCents(price);
  if (amountCents <= 0 || priceCents <= 0) return 0;
  const millis = (BigInt(amountCents) * 1000n + BigInt(priceCents) / 2n) / BigInt(priceCents);
  return Number(millis) / 1000;
}

/** Porcentaje de un importe en centavos, redondeado al centavo más cercano. */
export function percentOfCents(amountCents: number, ratePercent: DecimalInput): number {
  const rateCents = moneyToCents(ratePercent);
  if (!Number.isFinite(amountCents) || amountCents < 0 || rateCents < 0) throw new RangeError("Porcentaje inválido");
  const result = Number((BigInt(Math.round(amountCents)) * BigInt(rateCents) + 5000n) / 10000n);
  if (!Number.isSafeInteger(result)) throw new RangeError("Comisión demasiado grande");
  return result;
}
