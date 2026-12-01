export function round1(value: number): number {
  return Math.round(value * 10) / 10
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

export function roundOrNull(value: number | null): number | null {
  return value === null ? null : round1(value)
}
