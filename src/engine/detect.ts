// FIND → RANK → ROUTE.
// FIND: daily energy balance per DT. RANK: explainable meter-level signals.
// ROUTE: an inspection queue ordered by estimated rupees lost × confidence.
import { Network, Consumer, Transformer } from './simulate'
import { median } from './rng'

export interface Settings {
  tariffRs: number // ₹ per kWh used to value losses (assumption, editable in the UI)
  techAllowancePct: number // expected technical loss, fraction
  windowDays: number // recent window used for loss estimates
}

export const DEFAULT_SETTINGS: Settings = { tariffRs: 6, techAllowancePct: 0.06, windowDays: 30 }

export type ReasonCode = 'stopped' | 'drop' | 'tamper' | 'low_vs_peers' | 'dt_confirms' | 'dt_disagrees'

export interface Reason {
  code: ReasonCode
  label: string
  detail: string
  confidence: number
}

export interface Flag {
  consumerId: string
  dtId: string
  category: Consumer['category']
  reasons: Reason[]
  confidence: number
  lostKwh: number // over the recent window
  lostRs: number
  priority: number
  since: number | null // day the problem appears to start
  expected: number[] // what the meter "should" have read, for charting
}

export interface DtBalance {
  dtId: string
  name: string
  consumers: number
  input: number[]
  billed: number[]
  lossPct: number[]
  recentLossPct: number
  earlyLossPct: number
  excessKwhPerDay: number // above technical allowance, recent window
  explainedKwhPerDay: number // by flagged meters
  unexplainedKwhPerDay: number
  hookSuspect: { since: number; jumpPct: number } | null
}

export interface Analysis {
  balances: DtBalance[]
  flags: Flag[]
  feeder: { input: number; billed: number; lossPct: number; lostRsPerMonth: number }
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

function rollingMedian(xs: number[], w: number): number[] {
  return xs.map((_, i) => median(xs.slice(Math.max(0, i - w + 1), i + 1)))
}

export interface Peers {
  kwh: number[] // median metered kWh/day of same-category consumers on the DT
  util: number[] // median kWh/day per sanctioned kW, same group
}

export function peerMedians(net: Network): Map<string, Peers> {
  const out = new Map<string, Peers>()
  for (const dt of net.dts) {
    for (const cat of ['domestic', 'commercial'] as const) {
      const group = net.consumers.filter(c => c.dtId === dt.id && c.category === cat)
      const kwh = new Array(net.days).fill(0).map((_, d) => median(group.map(c => c.metered[d])) || 1)
      const util = new Array(net.days).fill(0).map((_, d) => median(group.map(c => c.metered[d] / c.sanctionedKw)) || 1)
      out.set(`${dt.id}|${cat}`, { kwh, util })
    }
  }
  return out
}

export function detectMeter(c: Consumer, peers: Peers, s: Settings): Flag | null {
  const D = c.metered.length
  const peer = peers.kwh
  const ratio = c.metered.map((m, d) => m / Math.max(peer[d], 0.01))
  const smooth = rollingMedian(ratio, 7)
  const reasons: Reason[] = []
  let since: number | null = null
  let baseRatio = 1

  // Stopped meter: a run of zero reads while the DT is supplying.
  let run = 0
  let runStart = -1
  for (let d = 0; d < D; d++) {
    if (c.metered[d] === 0) {
      if (run === 0) runStart = d
      run++
    } else run = 0
  }
  if (run >= 5) {
    since = runStart
    baseRatio = median(ratio.slice(Math.max(0, runStart - 21), runStart)) || 1
    reasons.push({ code: 'stopped', label: 'Zero reads with supply on', detail: `${run} days of zero consumption`, confidence: 0.9 })
  }

  // Sustained drop relative to peers (seasonality and weekly pattern cancel out).
  if (!reasons.length) {
    let best = { s: -1, before: 0, after: 0, gap: 0 }
    for (let k = 14; k <= D - 10; k++) {
      const before = median(smooth.slice(0, k))
      const after = median(smooth.slice(k))
      if (before - after > best.gap) best = { s: k, before, after, gap: before - after }
    }
    const last7 = median(ratio.slice(D - 7))
    if (best.s > 0 && best.before > 0.3 && best.after < 0.6 * best.before && last7 < 0.65 * best.before) {
      // smoothing lags the true change by a few days; step back to where the raw ratio first fell
      let start = best.s
      while (start > 1 && ratio[start - 1] < 0.7 * best.before) start--
      since = start
      baseRatio = best.before
      const depth = 1 - best.after / best.before
      reasons.push({
        code: 'drop',
        label: 'Sudden, lasting drop vs neighbours',
        detail: `Down ${Math.round(depth * 100)}% from day ${start + 1}, not recovered`,
        confidence: Math.min(0.9, 0.45 + depth * 0.5),
      })
    }
  }

  // Tamper events logged by the meter.
  if (c.tamperDays.length) {
    if (since === null) since = c.tamperDays[0]
    reasons.push({
      code: 'tamper',
      label: 'Tamper events logged',
      detail: `${c.tamperDays.length} event(s), first on day ${c.tamperDays[0] + 1}`,
      confidence: 0.8,
    })
  }

  // Persistently far below what similar connections draw per sanctioned kW.
  const rel = median(c.metered.map((m, d) => m / c.sanctionedKw / Math.max(peers.util[d], 0.01)))
  let lowExpected: number[] | null = null
  if (!reasons.some(r => r.code === 'drop' || r.code === 'stopped') && rel < 0.65) {
    reasons.push({
      code: 'low_vs_peers',
      label: 'Far below similar connections',
      detail: `Uses ${Math.round(rel * 100)}% of the typical ${c.category} draw for a ${c.sanctionedKw} kW connection`,
      confidence: Math.min(0.8, 0.5 + (0.65 - rel)),
    })
    if (since === null) since = 0
    lowExpected = peers.util.map(u => +(u * c.sanctionedKw).toFixed(2))
  }

  if (!reasons.length) return null

  if (reasons.some(r => r.code === 'tamper') && !reasons.some(r => r.code === 'drop' || r.code === 'stopped')) {
    baseRatio = since !== null && since > 14 ? median(ratio.slice(Math.max(0, since - 21), since)) || 1 : 1
  }

  const expected = lowExpected ?? peer.map((p, d) => (since !== null && d >= since ? +(p * baseRatio).toFixed(2) : c.metered[d]))
  let lostKwh = 0
  for (let d = D - s.windowDays; d < D; d++) lostKwh += Math.max(0, expected[d] - c.metered[d])
  const confidence = 1 - reasons.reduce((p, r) => p * (1 - r.confidence), 1)
  const lostRs = lostKwh * s.tariffRs

  return {
    consumerId: c.id,
    dtId: c.dtId,
    category: c.category,
    reasons,
    confidence: +confidence.toFixed(3),
    lostKwh: +lostKwh.toFixed(1),
    lostRs: Math.round(lostRs),
    priority: Math.round(lostRs * confidence),
    since,
    expected,
  }
}

export function dtBalance(dt: Transformer, consumers: Consumer[], flags: Flag[], s: Settings): DtBalance {
  const D = dt.input.length
  const billed = dt.input.map((_, d) => +sum(consumers.map(c => c.metered[d])).toFixed(2))
  const lossPct = dt.input.map((inp, d) => (inp > 0 ? (inp - billed[d]) / inp : 0))
  const W = s.windowDays
  const recentInput = sum(dt.input.slice(D - W))
  const recentBilled = sum(billed.slice(D - W))
  const recentLossPct = (recentInput - recentBilled) / recentInput
  const earlyInput = sum(dt.input.slice(0, W))
  const earlyLossPct = (earlyInput - sum(billed.slice(0, W))) / earlyInput
  const excess = Math.max(0, recentInput - recentBilled - recentInput * s.techAllowancePct) / W
  const explained = sum(flags.filter(f => f.dtId === dt.id && !f.reasons.some(r => r.code === 'dt_disagrees')).map(f => f.lostKwh)) / W
  const unexplained = Math.max(0, excess - explained)

  // Step change in DT loss that flagged meters don't account for → possible direct hooking.
  let hookSuspect: DtBalance['hookSuspect'] = null
  const smooth = rollingMedian(lossPct, 7)
  let best = { k: -1, jump: 0 }
  for (let k = 14; k <= D - 10; k++) {
    const jump = median(smooth.slice(k)) - median(smooth.slice(0, k))
    if (jump > best.jump) best = { k, jump }
  }
  const dailyInputRecent = recentInput / W
  if (best.jump > 0.04 && unexplained > 0.5 * best.jump * dailyInputRecent) {
    let k = best.k
    const before = median(smooth.slice(0, best.k))
    while (k > 1 && lossPct[k - 1] > before + 0.6 * best.jump) k--
    hookSuspect = { since: k, jumpPct: +(best.jump * 100).toFixed(1) }
  }

  return {
    dtId: dt.id,
    name: dt.name,
    consumers: consumers.length,
    input: dt.input,
    billed,
    lossPct,
    recentLossPct,
    earlyLossPct,
    excessKwhPerDay: +excess.toFixed(1),
    explainedKwhPerDay: +explained.toFixed(1),
    unexplainedKwhPerDay: +unexplained.toFixed(1),
    hookSuspect,
  }
}

// Cross-check a meter's drop against its transformer: if energy really went missing,
// the DT's unbilled energy rises by about the same amount on the same date.
// A drop the DT doesn't see (rooftop solar, a vacant house) is real reduced demand.
// `others` holds the daily gaps of other meters on the DT already believed to be losses,
// so their thefts don't get credited to this meter.
function gapSeries(f: Flag, c: Consumer): number[] {
  return f.expected.map((e, d) => (f.since !== null && d >= f.since ? Math.max(0, e - c.metered[d]) : 0))
}

export function corroborationRatio(f: Flag, c: Consumer, unbilled: number[], others: number[]): number | null {
  const code = f.reasons[0]?.code
  if ((code !== 'drop' && code !== 'stopped') || f.since === null || f.since < 14) return null
  const D = unbilled.length
  const a = f.since
  const b = Math.min(D, a + 14)
  const adj = unbilled.map((u, d) => u - others[d])
  const before = median(adj.slice(a - 14, a))
  const after = median(adj.slice(a, b))
  const gap = gapSeries(f, c)
  const meterGap = gap.slice(a, b).reduce((x, y) => x + y, 0) / (b - a)
  return meterGap > 0 ? (after - before) / meterGap : 0
}

function applyCorroboration(f: Flag, dtId: string, ratio: number | null, rise: number): Flag {
  if (ratio === null) return f
  const reasons = [...f.reasons]
  if (ratio >= 0.6) {
    reasons.push({ code: 'dt_confirms', label: `${dtId} balance confirms`, detail: `Unbilled energy on ${dtId} rose ~${Math.max(1, Math.round(rise))} kWh/day from the same date`, confidence: 0.6 })
  } else {
    reasons[0] = { ...reasons[0], confidence: +(reasons[0].confidence * 0.35).toFixed(2) }
    reasons.push({ code: 'dt_disagrees', label: `${dtId} balance doesn’t show it`, detail: 'Supply fell with the meter: likely rooftop solar or vacancy. Verify by phone first', confidence: 0 })
  }
  const confidence = 1 - reasons.reduce((p, r) => p * (1 - r.confidence), 1)
  return { ...f, reasons, confidence: +confidence.toFixed(3), priority: Math.round(f.lostRs * confidence) }
}

export function corroborateDt(flags: Flag[], dt: Transformer, consumers: Consumer[]): Flag[] {
  const D = dt.input.length
  const byId = new Map(consumers.map(c => [c.id, c]))
  const unbilled = dt.input.map((inp, d) => inp - consumers.reduce((t, x) => t + x.metered[d], 0))
  const gaps = new Map(flags.map(f => [f.consumerId, gapSeries(f, byId.get(f.consumerId)!)]))
  const sumOthers = (self: string, keep: Set<string>) =>
    new Array(D).fill(0).map((_, d) => {
      let t = 0
      for (const [id, g] of gaps) if (id !== self && keep.has(id)) t += g[d]
      return t
    })
  // Pass 1: assume every other flag is a loss. Pass 2: only those pass 1 confirmed (or that can't be checked).
  let believed = new Set(flags.map(f => f.consumerId))
  let ratios = new Map<string, number | null>()
  for (let pass = 0; pass < 2; pass++) {
    ratios = new Map(flags.map(f => [f.consumerId, corroborationRatio(f, byId.get(f.consumerId)!, unbilled, sumOthers(f.consumerId, believed))]))
    believed = new Set(flags.filter(f => { const r = ratios.get(f.consumerId); return r === null || r! >= 0.6 }).map(f => f.consumerId))
  }
  return flags.map(f => {
    const r = ratios.get(f.consumerId) ?? null
    const g = gaps.get(f.consumerId)!
    const rise = r !== null && f.since !== null ? r * (g.slice(f.since, f.since + 14).reduce((x, y) => x + y, 0) / Math.min(14, D - f.since)) : 0
    return applyCorroboration(f, dt.id, r, rise)
  })
}

export function analyse(net: Network, s: Settings = DEFAULT_SETTINGS): Analysis {
  const peers = peerMedians(net)
  const byDt = new Map(net.dts.map(dt => [dt.id, net.consumers.filter(c => c.dtId === dt.id)]))
  const flags = net.dts
    .flatMap(dt => {
      const cons = byDt.get(dt.id)!
      const raw = cons.map(c => detectMeter(c, peers.get(`${c.dtId}|${c.category}`)!, s)).filter((f): f is Flag => f !== null)
      return corroborateDt(raw, dt, cons)
    })
    .sort((a, b) => b.priority - a.priority)
  const balances = net.dts.map(dt => dtBalance(dt, net.consumers.filter(c => c.dtId === dt.id), flags, s))
  const W = s.windowDays
  const input = sum(balances.map(b => sum(b.input.slice(net.days - W))))
  const billed = sum(balances.map(b => sum(b.billed.slice(net.days - W))))
  const lostAboveAllowance = Math.max(0, input - billed - input * s.techAllowancePct)
  return {
    balances,
    flags,
    feeder: { input, billed, lossPct: (input - billed) / input, lostRsPerMonth: Math.round(lostAboveAllowance * s.tariffRs) },
  }
}

export interface Evaluation {
  totalTheft: number
  flagged: number
  truePositives: number
  precisionAt: (k: number) => number
  recall: number
  hookDt: string | null
  hookFound: boolean
}

export function evaluate(net: Network, a: Analysis): Evaluation {
  const truth = new Set(net.consumers.filter(c => c.truth).map(c => c.id))
  const hits = a.flags.filter(f => truth.has(f.consumerId))
  const hookDt = net.dts.find(d => d.hookStart !== null)?.id ?? null
  return {
    totalTheft: truth.size,
    flagged: a.flags.length,
    truePositives: hits.length,
    precisionAt: k => {
      const top = a.flags.slice(0, k)
      return top.length ? top.filter(f => truth.has(f.consumerId)).length / top.length : 0
    },
    recall: truth.size ? hits.length / truth.size : 0,
    hookDt,
    hookFound: hookDt !== null && a.balances.some(b => b.dtId === hookDt && b.hookSuspect !== null),
  }
}
