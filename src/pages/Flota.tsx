import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/Icon'
import { errorText, getApi } from '../lib/api'
import { PERIODS, type Period } from '../lib/calc'
import { fleetRows, fleetTotals } from '../lib/fleet'
import { formatMeter, formatNumber, formatRSD, plural } from '../lib/format'
import { SECTION_COPY, consumptionUnit, unitOfSection, type Section } from '../lib/sections'
import { unitFor, type Expense, type FuelPrice, type Vehicle } from '../lib/types'

interface Props {
  section: Section
  vehicles: Vehicle[] // samo iz ovog dela
  fuelPrices: FuelPrice[]
  /** vozila koja imaju upozorenje (podsetnik) */
  alertIds: Set<string>
  period: Period
  onPeriod: (p: Period) => void
  onOpen: (vehicleId: string) => void
}

/** Sva vozila (ili sve mašine) na jednom mestu: trošak, cena po km, potrošnja. Dodir otvara pregled vozila. */
export function Flota({ section, vehicles, fuelPrices, alertIds, period, onPeriod, onOpen }: Props) {
  const [expenses, setExpenses] = useState<Expense[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const unit = unitOfSection(section)
  const copy = SECTION_COPY[section]

  useEffect(() => {
    let alive = true
    getApi()
      .owner.listAllExpenses()
      .then((list) => alive && setExpenses(list))
      .catch((e) => alive && setError(errorText(e)))
    return () => {
      alive = false
    }
  }, [vehicles])

  const rows = useMemo(() => (expenses ? fleetRows(vehicles, expenses, fuelPrices, period) : []), [vehicles, expenses, fuelPrices, period])
  const totals = useMemo(() => fleetTotals(rows), [rows])
  const periodLabel = PERIODS.find((p) => p.id === period)?.label.toLowerCase()

  return (
    <section className="card" aria-labelledby="fleet-title">
      <h2 className="card-title" id="fleet-title">
        Pregled flote
      </h2>
      <p className="card-sub">
        {section === 'vozila' ? 'Sva vozila' : 'Sve mašine'} · {periodLabel} · dodirnite red za detalje
      </p>
      <div className="pills" role="group" aria-label="Period">
        {PERIODS.map((p) => (
          <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => onPeriod(p.id)}>
            {p.label}
          </button>
        ))}
      </div>

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : expenses === null ? (
        <p className="muted">Učitavanje…</p>
      ) : (
        <>
          <ul className="fleet">
            {rows.map(({ vehicle: v, summary: s }) => {
              const fuelUnit = unitFor(v.fuel_type)
              return (
                <li key={v.id}>
                  <button type="button" className="fleet-row" onClick={() => onOpen(v.id)}>
                    <span className="fleet-main">
                      <span className="fleet-name">
                        {alertIds.has(v.id) && (
                          <span className="fleet-alert" aria-label="ima upozorenje">
                            <Icon name="warn" size={16} />
                          </span>
                        )}
                        {v.name}
                      </span>
                      <span className="fleet-sub">
                        {[
                          v.plate,
                          s.usage !== null ? formatMeter(s.usage, unit, true) : null,
                          s.fuel ? `${formatNumber(unit === 'h' ? s.fuel.perUnit : s.fuel.per100, unit === 'h' ? 2 : 1)} ${consumptionUnit(unit, fuelUnit)}` : null,
                          s.pending > 0 ? `${s.pending} bez iznosa` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <span className="fleet-numbers">
                      <strong>{formatRSD(s.total, 0)}</strong>
                      <small>{s.costPerUnit !== null ? `${formatNumber(s.costPerUnit, 2)} ${copy.costUnit}` : `— ${copy.costUnit}`}</small>
                    </span>
                    <Icon name="chevron" size={18} />
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="fleet-total">
            <span>
              Ukupno · {rows.length} {section === 'vozila' ? plural(rows.length, 'vozilo', 'vozila', 'vozila') : plural(rows.length, 'mašina', 'mašine', 'mašina')}
            </span>
            <span className="fleet-numbers">
              <strong>{formatRSD(totals.total, 0)}</strong>
              <small>
                {totals.costPerUnit !== null
                  ? `${formatNumber(totals.costPerUnit, 2)} ${copy.costUnit} · ${formatMeter(totals.usage, unit, true)}`
                  : `— ${copy.costUnit}`}
              </small>
            </span>
          </div>
          <p className="hint">Troškovi bez amortizacije. Sipanja bez iznosa su obračunata po ceni goriva.</p>
        </>
      )}
    </section>
  )
}
