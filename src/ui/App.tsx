import { useMemo, useState } from 'react'
import { simulate, Network, Consumer } from '../engine/simulate'
import { analyse, evaluate, DEFAULT_SETTINGS, Flag, DtBalance, ReasonCode } from '../engine/detect'

const fmt = (n: number, d = 0) => n.toLocaleString('en-IN', { maximumFractionDigits: d, minimumFractionDigits: d })
const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`

function dayLabel(net: Network, day: number): string {
  const dt = new Date(net.startDate + 'T00:00:00Z')
  dt.setUTCDate(dt.getUTCDate() + day)
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

const REASON_STYLE: Record<ReasonCode, string> = {
  stopped: 'chip red',
  drop: 'chip amber',
  tamper: 'chip red',
  low_vs_peers: 'chip blue',
  dt_confirms: 'chip green',
  dt_disagrees: 'chip grey',
}

function truthLabel(c: Consumer): { text: string; ok: boolean | null } {
  if (c.truth) return { text: c.truth.replace('_', ' '), ok: true }
  if (c.solarFrom !== null) return { text: 'rooftop solar (legit)', ok: false }
  if (c.vacation) return { text: 'vacation (legit)', ok: false }
  return { text: 'normal', ok: false }
}

function Line({ series, color, max, w, h, dash }: { series: number[]; color: string; max: number; w: number; h: number; dash?: string }) {
  const pts = series.map((v, i) => `${(i / (series.length - 1)) * w},${h - (v / max) * h}`).join(' ')
  return <polyline points={pts} fill="none" stroke={color} strokeWidth={2} strokeDasharray={dash} />
}

function MeterChart({ net, c, f }: { net: Network; c: Consumer; f: Flag }) {
  const w = 640
  const h = 180
  const max = Math.max(...c.metered, ...f.expected) * 1.1 || 1
  const x = (d: number) => (d / (net.days - 1)) * w
  return (
    <svg viewBox={`0 0 ${w} ${h + 24}`} className="chart" role="img" aria-label={`Daily kWh for ${c.id}: metered against expected`}>
      {f.since !== null && <rect x={x(f.since)} y={0} width={w - x(f.since)} height={h} fill="#F2A93B14" />}
      <Line series={f.expected} color="#8E9BB0" max={max} w={w} h={h} dash="5 4" />
      <Line series={c.metered} color="#F2A93B" max={max} w={w} h={h} />
      {c.tamperDays.map(d => (
        <circle key={d} cx={x(d)} cy={10} r={5} fill="#E5484D" />
      ))}
      {[0, 30, 60, 89].map(d => (
        <text key={d} x={Math.min(x(d), w - 40)} y={h + 18} className="axis">
          {dayLabel(net, d)}
        </text>
      ))}
    </svg>
  )
}

function DtCard({ b, net, active, onClick, settingsAllowance }: { b: DtBalance; net: Network; active: boolean; onClick: () => void; settingsAllowance: number }) {
  const w = 260
  const h = 56
  const max = 0.35
  const series = b.lossPct.map(v => Math.max(0, Math.min(max, v)))
  const exc = b.excessKwhPerDay || 1
  const explainedShare = Math.min(1, b.explainedKwhPerDay / exc)
  return (
    <button className={`dtcard ${active ? 'active' : ''} ${b.hookSuspect ? 'hook' : ''}`} onClick={onClick}>
      <div className="dthead">
        <span className="dtid">{b.dtId}</span>
        <span className="dtname">{b.name}</span>
        <span className="dtcons">{b.consumers} meters</span>
      </div>
      <div className="dtloss">
        <span className={`big ${b.recentLossPct > settingsAllowance + 0.05 ? 'bad' : ''}`}>{pct(b.recentLossPct)}</span>
        <span className="muted">loss, last 30 days (was {pct(b.earlyLossPct)})</span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="spark" preserveAspectRatio="none" aria-hidden="true">
        <line x1={0} x2={w} y1={h - (settingsAllowance / max) * h} y2={h - (settingsAllowance / max) * h} stroke="#3FA7D6" strokeDasharray="3 3" />
        <Line series={series} color="#F2A93B" max={max} w={w} h={h} />
      </svg>
      <div className="split" title="Excess loss explained by flagged meters vs unexplained">
        <div className="exp" style={{ width: `${explainedShare * 100}%` }} />
      </div>
      <div className="muted small">
        {fmt(b.excessKwhPerDay, 0)} kWh/day above allowance · {fmt(Math.min(b.explainedKwhPerDay, b.excessKwhPerDay), 0)} explained by flagged meters
      </div>
      {b.hookSuspect && (
        <div className="hookbadge">
          Unexplained jump of {b.hookSuspect.jumpPct} pts from {dayLabel(net, b.hookSuspect.since)} that no flagged meter explains: check for direct hooking on this DT
        </div>
      )}
    </button>
  )
}

export default function App() {
  const [seed, setSeed] = useState(2027)
  const [tariff, setTariff] = useState(DEFAULT_SETTINGS.tariffRs)
  const [showTruth, setShowTruth] = useState(false)
  const [dtFilter, setDtFilter] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)

  const net = useMemo(() => simulate(seed), [seed])
  const settings = { ...DEFAULT_SETTINGS, tariffRs: tariff }
  const a = useMemo(() => analyse(net, settings), [net, tariff])
  const ev = useMemo(() => evaluate(net, a), [net, a])
  const byId = useMemo(() => new Map(net.consumers.map(c => [c.id, c])), [net])

  const queue = a.flags.filter(f => !dtFilter || f.dtId === dtFilter)
  const sel = a.flags.find(f => f.consumerId === (selected ?? queue[0]?.consumerId))
  const selC = sel ? byId.get(sel.consumerId)! : null
  const lostMwh = (a.feeder.input - a.feeder.billed - a.feeder.input * settings.techAllowancePct) / 1000

  return (
    <div className="app">
      <header>
        <div>
          <h1>
            Grid<span>Sense</span>
          </h1>
          <p className="sub">
            Smart meter loss &amp; theft detection · {net.feeder} · {net.dts.length} transformers · {net.consumers.length} meters ·{' '}
            {net.days} days of daily reads
          </p>
        </div>
        <div className="controls">
          <label>
            Tariff ₹/kWh
            <input type="number" min={1} max={15} step={0.5} value={tariff} onChange={e => setTariff(Math.max(1, Number(e.target.value) || 1))} />
          </label>
          <button
            onClick={() => {
              setSeed(Math.floor(Math.random() * 100000))
              setSelected(null)
              setDtFilter(null)
            }}
          >
            New network
          </button>
          <label className="toggle">
            <input type="checkbox" checked={showTruth} onChange={e => setShowTruth(e.target.checked)} />
            Show ground truth
          </label>
        </div>
      </header>

      <section className="tiles">
        <div className="tile">
          <span className="label">Feeder loss, last 30 days</span>
          <span className="value">{pct(a.feeder.lossPct)}</span>
          <span className="muted">technical allowance {pct(settings.techAllowancePct, 0)}</span>
        </div>
        <div className="tile">
          <span className="label">Energy lost above allowance</span>
          <span className="value">{fmt(lostMwh, 1)} MWh</span>
          <span className="muted">in 30 days</span>
        </div>
        <div className="tile">
          <span className="label">Estimated value</span>
          <span className="value">₹{fmt(a.feeder.lostRsPerMonth)}</span>
          <span className="muted">per month at ₹{tariff}/kWh (assumed)</span>
        </div>
        <div className="tile">
          <span className="label">Meters to inspect</span>
          <span className="value">
            {a.flags.length} <small>of {net.consumers.length}</small>
          </span>
          <span className="muted">{(n => `${n} transformer${n === 1 ? '' : 's'} with unexplained loss`)(a.balances.filter(b => b.hookSuspect).length)}</span>
        </div>
      </section>

      {showTruth && (
        <section className="truth">
          <b>Scored against injected ground truth:</b> {ev.totalTheft} theft/tamper cases hidden in the network · caught {ev.truePositives} (recall{' '}
          {pct(ev.recall, 0)}) · top 10 of the queue {pct(ev.precisionAt(10), 0)} correct · top 20 {pct(ev.precisionAt(20), 0)} · hooked DT{' '}
          {ev.hookDt} {ev.hookFound ? 'found' : 'missed'}. Legitimate drops (rooftop solar, vacations) are included as traps.
        </section>
      )}

      <h2>
        <span className="step">1 · FIND</span> Energy balance per transformer
      </h2>
      <p className="muted lead">DT meter input vs the sum of its consumer meters, daily. Dashed line = technical loss allowance. Click a DT to filter the queue.</p>
      <section className="dts">
        {a.balances.map(b => (
          <DtCard
            key={b.dtId}
            b={b}
            net={net}
            active={dtFilter === b.dtId}
            settingsAllowance={settings.techAllowancePct}
            onClick={() => {
              setDtFilter(dtFilter === b.dtId ? null : b.dtId)
              setSelected(null)
            }}
          />
        ))}
      </section>

      <h2>
        <span className="step">2 · RANK · 3 · ROUTE</span> Inspection queue{dtFilter ? ` · ${dtFilter}` : ''}
      </h2>
      <p className="muted lead">Ranked by estimated rupees lost in the last 30 days × confidence. Every flag says why.</p>
      <section className="work">
        <div className="queue">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Meter</th>
                <th>Why flagged</th>
                <th className="num">Conf.</th>
                <th className="num">₹ / 30 days</th>
                {showTruth && <th>Truth</th>}
              </tr>
            </thead>
            <tbody>
              {queue.map((f, i) => {
                const c = byId.get(f.consumerId)!
                const t = truthLabel(c)
                return (
                  <tr key={f.consumerId} className={sel?.consumerId === f.consumerId ? 'sel' : ''} onClick={() => setSelected(f.consumerId)}>
                    <td>{i + 1}</td>
                    <td>
                      <b>{f.consumerId}</b>
                      <div className="muted small">
                        {f.category} · {c.sanctionedKw} kW
                      </div>
                    </td>
                    <td>
                      {f.reasons.map(r => (
                        <span key={r.code} className={REASON_STYLE[r.code]}>
                          {r.label}
                        </span>
                      ))}
                    </td>
                    <td className="num">{pct(f.confidence, 0)}</td>
                    <td className="num">₹{fmt(f.lostRs)}</td>
                    {showTruth && <td className={t.ok ? 'tp' : 'fp'}>{t.ok ? '✓ ' : '✗ '}{t.text}</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        {sel && selC && (
          <aside className="detail">
            <h3>{sel.consumerId}</h3>
            <p className="muted small">
              {sel.dtId} · {sel.category} · sanctioned {selC.sanctionedKw} kW
              {sel.since !== null && sel.since > 0 ? ` · problem since ${dayLabel(net, sel.since)}` : ''}
            </p>
            <MeterChart net={net} c={selC} f={sel} />
            <p className="legend">
              <span className="sw amber" /> metered kWh/day <span className="sw grey" /> expected from neighbours
              {selC.tamperDays.length > 0 && (
                <>
                  {' '}
                  <span className="sw red" /> tamper event
                </>
              )}
            </p>
            <ul className="reasons">
              {sel.reasons.map(r => (
                <li key={r.code}>
                  <span className={REASON_STYLE[r.code]}>{r.label}</span> {r.detail}
                </li>
              ))}
            </ul>
            <div className="action">
              <b>Suggested action:</b>{' '}
              {sel.reasons.some(r => r.code === 'dt_disagrees')
                ? 'Low priority. Call the consumer first; confirm solar installation or vacancy before any visit.'
                : sel.reasons.some(r => r.code === 'stopped')
                  ? 'Meter replacement visit. Check for burnt or stopped meter and assess unbilled energy.'
                  : sel.reasons.some(r => r.code === 'tamper')
                    ? 'Enforcement visit with seal check; photograph meter and terminal cover.'
                    : 'Inspection visit: check for bypass at the service cable and meter terminals.'}
              <div className="muted small">
                Estimated {fmt(sel.lostKwh, 0)} kWh (₹{fmt(sel.lostRs)}) unbilled in the last 30 days.
              </div>
            </div>
            {showTruth && (
              <div className={`truthbox ${truthLabel(selC).ok ? 'tp' : 'fp'}`}>Ground truth: {truthLabel(selC).text}</div>
            )}
          </aside>
        )}
      </section>

      <footer>
        GridSense: concept prototype for the Odisha Energy Innovation Challenge &amp; Hackathon 2027 · Team GridSense (Vihar N). All data is simulated:
        a seeded feeder with injected theft, faulty meters, direct hooking and legitimate look-alikes. No real consumer data.
      </footer>
    </div>
  )
}
