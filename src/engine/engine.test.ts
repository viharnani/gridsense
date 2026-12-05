import { describe, it, expect } from 'vitest'
import { simulate, DAYS } from './simulate'
import { analyse, evaluate, detectMeter, DEFAULT_SETTINGS } from './detect'

describe('simulation', () => {
  const net = simulate(2027)

  it('is deterministic for a seed', () => {
    const again = simulate(2027)
    expect(again.consumers.length).toBe(net.consumers.length)
    expect(again.dts[0].input[10]).toBe(net.dts[0].input[10])
  })

  it('DT input covers billed consumption plus losses', () => {
    for (const dt of net.dts) {
      const cons = net.consumers.filter(c => c.dtId === dt.id)
      for (let d = 0; d < DAYS; d++) {
        const billed = cons.reduce((s, c) => s + c.metered[d], 0)
        expect(dt.input[d]).toBeGreaterThan(billed)
      }
    }
  })

  it('injects theft and exactly one hooked DT', () => {
    expect(net.consumers.some(c => c.truth)).toBe(true)
    expect(net.dts.filter(d => d.hookStart !== null).length).toBe(1)
  })
})

describe('detection', () => {
  it('flags a stopped meter with high confidence', () => {
    const peer = { kwh: new Array(DAYS).fill(5), util: new Array(DAYS).fill(2.5) }
    const metered = new Array(DAYS).fill(5).map((v, d) => (d >= 80 ? 0 : v))
    const f = detectMeter(
      { id: 'X', dtId: 'DT-01', category: 'domestic', sanctionedKw: 2, actual: [], metered, tamperDays: [], truth: null, truthStart: null, vacation: null },
      peer,
      DEFAULT_SETTINGS,
    )
    expect(f?.reasons[0].code).toBe('stopped')
    expect(f!.confidence).toBeGreaterThan(0.85)
    expect(f!.lostKwh).toBeCloseTo(50, 0)
  })

  it('does not flag a vacation that recovers', () => {
    const peer = { kwh: new Array(DAYS).fill(6), util: new Array(DAYS).fill(3) }
    const metered = new Array(DAYS).fill(6).map((v, d) => (d >= 40 && d < 50 ? 1 : v))
    const f = detectMeter(
      { id: 'V', dtId: 'DT-01', category: 'domestic', sanctionedKw: 2, actual: [], metered, tamperDays: [], truth: null, truthStart: null, vacation: { start: 40, end: 50 } },
      peer,
      DEFAULT_SETTINGS,
    )
    expect(f).toBeNull()
  })

  it('finds nearly all injected theft and keeps the top of the queue precise', () => {
    const seeds = [2027, 7, 42, 1, 99]
    let p10 = 0
    for (const seed of seeds) {
      const net = simulate(seed)
      const ev = evaluate(net, analyse(net))
      expect(ev.recall).toBeGreaterThan(0.9)
      p10 += ev.precisionAt(10)
    }
    expect(p10 / seeds.length).toBeGreaterThanOrEqual(0.8)
  })

  it('finds the hooked transformer and demotes solar look-alikes in the demo network', () => {
    const net = simulate(2027)
    const a = analyse(net)
    const ev = evaluate(net, a)
    expect(ev.hookFound).toBe(true)
    expect(ev.precisionAt(10)).toBeGreaterThanOrEqual(0.9)
    const solarIds = new Set(net.consumers.filter(c => c.solarFrom !== null).map(c => c.id))
    const demoted = a.flags.filter(f => solarIds.has(f.consumerId) && f.reasons.some(r => r.code === 'dt_disagrees'))
    expect(demoted.length).toBeGreaterThan(0)
  })
})
