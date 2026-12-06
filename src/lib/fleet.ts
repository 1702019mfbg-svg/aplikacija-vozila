import { applyFuelPrices, round2, summarize, type Period, type Summary } from './calc'
import type { Expense, FuelPrice, Vehicle } from './types'

export interface FleetRow {
  vehicle: Vehicle
  summary: Summary
}

/**
 * Pregled flote: isti proračun kao na pregledu jednog vozila (bez amortizacije), za svako vozilo iz liste.
 * Poređano po trošku, najskuplje prvo.
 */
export function fleetRows(vehicles: Vehicle[], expenses: Expense[], prices: FuelPrice[], period: Period, now = new Date()): FleetRow[] {
  const byVehicle = new Map<string, Expense[]>()
  for (const e of expenses) byVehicle.set(e.vehicle_id, [...(byVehicle.get(e.vehicle_id) ?? []), e])
  return vehicles
    .map((vehicle) => ({
      vehicle,
      summary: summarize(vehicle, applyFuelPrices(byVehicle.get(vehicle.id) ?? [], vehicle.fuel_type, prices), period, { includeAmort: false, now }),
    }))
    .sort((a, b) => b.summary.total - a.summary.total || a.vehicle.name.localeCompare(b.vehicle.name, 'sr'))
}

export interface FleetTotals {
  total: number
  usage: number
  /** RSD po km (po satu) za sva vozila zajedno; računaju se samo vozila kojima je poznato pređeno */
  costPerUnit: number | null
  pending: number
}

export function fleetTotals(rows: FleetRow[]): FleetTotals {
  const total = round2(rows.reduce((s, r) => s + r.summary.total, 0))
  const measured = rows.filter((r) => r.summary.usage !== null)
  const usage = measured.reduce((s, r) => s + (r.summary.usage as number), 0)
  const measuredTotal = measured.reduce((s, r) => s + r.summary.total, 0)
  return {
    total,
    usage: Math.round(usage * 10) / 10,
    costPerUnit: usage > 0 ? measuredTotal / usage : null,
    pending: rows.reduce((s, r) => s + r.summary.pending, 0),
  }
}
