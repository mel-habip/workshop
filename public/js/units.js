// Weight units, shared by the server and the screens. Every stored weight and every API field is in
// kilograms; pounds exist only where a number is typed, spoken or shown.

export const UNITS = ['kg', 'lb'];
const KG_PER_LB = 0.45359237;

/** Stored kg -> the number to show in `unit` (2 decimals, so 135 lb comes back as 135). */
export function fromKg(kg, unit) {
  if (kg === null || kg === undefined) return null;
  return Math.round((unit === 'lb' ? kg / KG_PER_LB : kg) * 100) / 100;
}

/** A number in `unit` -> kg to store (4 decimals, enough to convert back exactly). */
export function toKg(value, unit) {
  if (value === null || value === undefined) return null;
  return Math.round((unit === 'lb' ? value * KG_PER_LB : value) * 10000) / 10000;
}
