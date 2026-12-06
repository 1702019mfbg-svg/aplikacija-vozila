import { applyFuelPrices, unitPrice } from './calc'
import { formatDate } from './format'
import { categoryLabel, type Driver, type Expense, type FuelPrice, type Reminder, type Vehicle } from './types'

export interface BackupData {
  vehicles: Vehicle[]
  expenses: Expense[]
  reminders: Reminder[]
  drivers: Driver[]
  fuelPrices: FuelPrice[]
}

/** Rezervna kopija svih podataka vlasnika (bez PIN-ova vozača: oni se nigde ne čitaju). */
export function buildBackupJson(data: BackupData, now = new Date()): string {
  return JSON.stringify(
    {
      app: 'troskovi-vozila',
      version: 1,
      created_at: now.toISOString(),
      vehicles: data.vehicles,
      expenses: data.expenses.map(({ calc: _calc, ...e }) => e),
      reminders: data.reminders,
      drivers: data.drivers,
      fuel_prices: data.fuelPrices,
    },
    null,
    1,
  )
}

/** Tekst koji počinje sa = + - @ Excel bi izvršio kao formulu; dodajemo apostrof ispred. */
const safeText = (s: string): string => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s)
const cell = (value: string): string => (/[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
const num = (n: number | null, decimals: number): string => (n === null ? '' : n.toFixed(decimals).replace('.', ','))

/** Svi troškovi svih vozila i mašina u jednoj tabeli za Excel (separator ";", decimalni zarez, UTF-8 sa BOM). */
export function buildFleetCsv(data: Pick<BackupData, 'vehicles' | 'expenses' | 'fuelPrices'>): string {
  const header = [
    'Datum', 'Vozilo', 'Registracija', 'Vrsta', 'Iznos (RSD)', 'Brojač', 'Jedinica', 'Litara', 'Pun rezervoar', 'Napomena', 'Uneo',
    'Cena po litru (RSD)', 'Iznos obračunat po ceni goriva',
  ]
  const rows: string[][] = []
  for (const v of [...data.vehicles].sort((a, b) => a.name.localeCompare(b.name, 'sr'))) {
    const own = applyFuelPrices(data.expenses.filter((e) => e.vehicle_id === v.id), v.fuel_type, data.fuelPrices)
    own.sort((a, b) => a.expense_date.localeCompare(b.expense_date) || a.created_at.localeCompare(b.created_at))
    for (const e of own) {
      rows.push([
        formatDate(e.expense_date, false),
        safeText(v.name),
        safeText(v.plate ?? ''),
        categoryLabel(e.category),
        num(e.amount, 2),
        num(e.odometer, v.meter_unit === 'h' ? 1 : 0),
        e.odometer !== null ? v.meter_unit : '',
        num(e.liters, 2),
        e.category === 'gorivo' ? (e.full_tank ? 'Da' : 'Ne') : '',
        safeText((e.note ?? '').replace(/\s+/g, ' ').trim()),
        safeText(e.driver_name ?? ''),
        num(unitPrice(e), 2),
        e.calc ? 'Da' : '',
      ])
    }
  }
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n'
}

export function downloadFile(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
