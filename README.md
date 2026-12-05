# GridSense

**Find, rank and route electricity losses from smart meter and transformer data.**

Concept prototype for the **Odisha Energy Innovation Challenge & Hackathon 2027** (PanIIT Alumni India × Energy Department, Government of Odisha). Challenge area: smart meter analytics and power theft detection. Team GridSense, Vihar N.

## What it does

1. **FIND: energy balance per transformer.** Every day, compare each distribution transformer's (DT) input with the sum of its consumer meters. Loss shows up per DT in kWh, % and ₹ against a technical-loss allowance.
2. **RANK: explainable meter flags.**
   - Zero reads while supply is on
   - A sudden, lasting drop compared with neighbours (seasonality cancels out)
   - Tamper events logged by the meter
   - Persistently low use for the sanctioned load
3. **Cross-check with the DT.** A real theft drop shows up as extra unbilled energy on the DT from the same date. A drop the DT doesn't see, such as rooftop solar or a vacant house, is demoted and marked "call first", so field teams aren't sent on wasted visits.
4. **ROUTE: an inspection queue.** Meters are ranked by estimated ₹ lost in the last 30 days × confidence, each with a suggested action.
5. **Hooking detection.** A step jump in DT loss that no flagged meter explains is flagged as possible direct hooking on that transformer.

## The data

Everything is **simulated**: a seeded 11 kV feeder with 6 DTs, about 300 meters and 90 days of daily reads. It includes:

- seasonal and weekly load patterns
- sanctioned loads
- injected bypass, stopped meters, under-recording, tamper and direct hooking
- legitimate look-alikes (rooftop solar, vacations) as traps

Turn on **Show ground truth** to score the queue against what was injected.

Across test seeds it catches over 90% of injected cases, and on average 80% or more of the top 10 in the queue are real cases. Legitimate solar look-alikes still get through sometimes; that is what the Stage 2 supervised model and field feedback loop are for.

No real consumer data is used.

## Run

```bash
npm ci
npm test        # engine tests
npm run dev
```

## Stack

- **Prototype:** TypeScript, React, Vite and Vitest, with no backend.
- **Stage 2 plan:** a Python pipeline (PostgreSQL, streaming ingestion, scikit-learn / LightGBM) trained on labelled theft data, with field results feeding back as labels.

MIT licence.
