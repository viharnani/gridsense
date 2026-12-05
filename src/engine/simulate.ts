// Simulated 11 kV feeder → distribution transformers (DTs) → consumer meters.
// Real consumption ("actual") is what the DT supplies; "metered" is what billing sees.
// Theft and meter faults are injected so the detectors can be scored against ground truth.
import { makeRng, uniform, intBetween, normal, Rng } from './rng'

export const DAYS = 90

export type Category = 'domestic' | 'commercial'

export type TheftType =
  | 'bypass' // meter bypassed part-way through: metered drops, actual doesn't
  | 'stopped' // meter reads zero while supply continues
  | 'under_recording' // meter records a fraction of use from the start
  | 'tamper' // tamper events, then reduced recording

export interface Consumer {
  id: string
  dtId: string
  category: Category
  sanctionedKw: number // contract demand on record, as in a discom's billing system
  actual: number[] // kWh/day really consumed
  metered: number[] // kWh/day billed
  tamperDays: number[] // days a tamper event was logged by the meter
  truth: TheftType | null
  truthStart: number | null
  vacation: { start: number; end: number } | null // legitimate dip, a false-positive trap
  solarFrom: number | null // legitimate permanent drop: new rooftop solar, not yet on record
}

export interface Transformer {
  id: string
  name: string
  techLossPct: number // technical loss on this DT (lines, transformer)
  hookKwh: number[] // unmetered direct-hooking load (ground truth)
  hookStart: number | null
  input: number[] // kWh/day measured by the DT meter
}

export interface Network {
  feeder: string
  days: number
  startDate: string
  dts: Transformer[]
  consumers: Consumer[]
}

const DT_NAMES = ['Market Road', 'Temple Lane', 'Station Colony', 'River Side', 'School Square', 'Bypass Chowk']

function dailyShape(cat: Category, day: number): number {
  const dow = day % 7 // day 0 = Monday
  const season = 1 + 0.25 * (day / DAYS) // pre-summer ramp
  if (cat === 'commercial') return season * (dow === 6 ? 0.45 : dow === 5 ? 0.9 : 1)
  return season * (dow >= 5 ? 1.08 : 1)
}

function makeConsumer(rng: Rng, dtId: string, idx: number): Consumer {
  const category: Category = rng() < 0.15 ? 'commercial' : 'domestic'
  const base = category === 'commercial' ? uniform(rng, 15, 40) : uniform(rng, 4, 9)
  const actual: number[] = []
  for (let d = 0; d < DAYS; d++) {
    const noise = Math.exp(0.12 * normal(rng))
    actual.push(+(base * dailyShape(category, d) * noise).toFixed(2))
  }
  const loadFactor = category === 'commercial' ? 0.25 : 0.12
  const sanctionedKw = Math.max(0.5, Math.round((base / (24 * loadFactor)) * uniform(rng, 0.92, 1.08) * 2) / 2)
  return {
    id: `${dtId}-C${String(idx + 1).padStart(3, '0')}`,
    dtId,
    category,
    sanctionedKw,
    actual,
    metered: [...actual],
    tamperDays: [],
    truth: null,
    truthStart: null,
    vacation: null,
    solarFrom: null,
  }
}

function injectTheft(rng: Rng, c: Consumer, type: TheftType): void {
  c.truth = type
  if (type === 'bypass') {
    const s = intBetween(rng, 35, 70)
    const f = uniform(rng, 0.25, 0.5)
    c.truthStart = s
    for (let d = s; d < DAYS; d++) c.metered[d] = +(c.actual[d] * f).toFixed(2)
  } else if (type === 'stopped') {
    const s = intBetween(rng, 50, 78)
    c.truthStart = s
    for (let d = s; d < DAYS; d++) c.metered[d] = 0
  } else if (type === 'under_recording') {
    const f = uniform(rng, 0.35, 0.55)
    c.truthStart = 0
    for (let d = 0; d < DAYS; d++) c.metered[d] = +(c.actual[d] * f).toFixed(2)
  } else {
    const s = intBetween(rng, 30, 65)
    c.truthStart = s
    const n = intBetween(rng, 1, 4)
    for (let i = 0; i < n; i++) c.tamperDays.push(Math.min(DAYS - 1, s + intBetween(rng, 0, 20)))
    c.tamperDays.sort((a, b) => a - b)
    for (let d = s; d < DAYS; d++) c.metered[d] = +(c.actual[d] * 0.6).toFixed(2)
  }
}

function injectSolar(rng: Rng, c: Consumer): void {
  // Rooftop solar cuts grid import for real: the DT supplies less too, so it is not a loss.
  const s = intBetween(rng, 30, 70)
  const offset = uniform(rng, 0.4, 0.65)
  c.solarFrom = s
  for (let d = s; d < DAYS; d++) {
    c.actual[d] = +(c.actual[d] * (1 - offset)).toFixed(2)
    c.metered[d] = c.actual[d]
  }
}

function injectVacation(rng: Rng, c: Consumer): void {
  const start = intBetween(rng, 20, 65)
  const end = start + intBetween(rng, 7, 12)
  c.vacation = { start, end }
  for (let d = start; d < Math.min(end, DAYS); d++) {
    c.actual[d] = +(c.actual[d] * 0.15).toFixed(2)
    c.metered[d] = c.actual[d]
  }
}

export function simulate(seed = 2027): Network {
  const rng = makeRng(seed)
  const dts: Transformer[] = []
  const consumers: Consumer[] = []
  const types: TheftType[] = ['bypass', 'stopped', 'under_recording', 'tamper']
  const hookDt = intBetween(rng, 0, DT_NAMES.length - 1)

  DT_NAMES.forEach((name, i) => {
    const id = `DT-${String(i + 1).padStart(2, '0')}`
    const n = intBetween(rng, 40, 70)
    const list: Consumer[] = []
    for (let k = 0; k < n; k++) list.push(makeConsumer(rng, id, k))

    for (const c of list) {
      const r = rng()
      if (r < 0.08) injectTheft(rng, c, types[Math.floor(rng() * types.length)])
      else if (r < 0.11) injectVacation(rng, c)
      else if (r < 0.13) injectSolar(rng, c)
    }

    const techLossPct = uniform(rng, 0.04, 0.07)
    const hookKwh = new Array(DAYS).fill(0)
    let hookStart: number | null = null
    if (i === hookDt) {
      hookStart = intBetween(rng, 40, 60)
      const load = uniform(rng, 70, 120)
      for (let d = hookStart; d < DAYS; d++) hookKwh[d] = +(load * Math.exp(0.1 * normal(rng))).toFixed(2)
    }
    const input = new Array(DAYS).fill(0).map((_, d) => {
      const real = list.reduce((s, c) => s + c.actual[d], 0)
      return +((real + hookKwh[d]) * (1 + techLossPct)).toFixed(2)
    })

    dts.push({ id, name, techLossPct, hookKwh, hookStart, input })
    consumers.push(...list)
  })

  return { feeder: '11 kV Feeder F-7 (simulated)', days: DAYS, startDate: '2026-09-01', dts, consumers }
}
