import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error: običan JavaScript fajl (Vercel funkcija), bez tipova
import handler, { buildCsv } from '../api/backup.js'
import { buildBackupJson, buildFleetCsv } from '../src/lib/backup'
import { fleetRows, fleetTotals } from '../src/lib/fleet'
import { queuedMeters } from '../src/lib/outbox'
import type { Expense, Vehicle } from '../src/lib/types'

function fakeResponse() {
  const out: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} }
  const res = {
    setHeader: (k: string, v: string) => void (out.headers[k] = v),
    status: (code: number) => ((out.status = code), res),
    json: (body: unknown) => ((out.body = body), res),
  }
  return { res, out }
}

const vehicles = [
  { id: 'v1', name: 'Iveco', plate: 'VA-225-EB', meter_unit: 'km', fuel_type: 'Dizel' },
  { id: 'v2', name: 'Linde', plate: null, meter_unit: 'h', fuel_type: 'TNG' },
]
const expenses = [
  { id: 'e1', vehicle_id: 'v1', expense_date: '2026-10-02', category: 'gorivo', amount: 40054.5, odometer: 300900, liters: 178, full_tank: true, note: null, driver_name: 'Marko', created_at: '2026-10-02T08:00:00Z' },
  { id: 'e2', vehicle_id: 'v2', expense_date: '2026-10-03', category: 'ostalo', amount: null, odometer: 4321.5, liters: null, full_tank: null, note: '=SUM(A1); "test"', driver_name: null, created_at: '2026-10-03T08:00:00Z' },
]

describe('nedeljna rezervna kopija (api/backup.js)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://abc.supabase.co/')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_test')
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubEnv('BACKUP_EMAIL', 'vlasnik@primer.rs')
    vi.stubEnv('CRON_SECRET', 'tajna-rec')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const cron = { headers: { authorization: 'Bearer tajna-rec' } }

  it('bez podešavanja kaže šta nedostaje i ne poziva ništa', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('BACKUP_EMAIL', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { res, out } = fakeResponse()
    await handler(cron, res)
    expect(out.status).toBe(500)
    expect(out.body.error).toContain('RESEND_API_KEY, BACKUP_EMAIL')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('bez tajne reči (bilo ko sa interneta) ne šalje ništa', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    for (const req of [{ headers: {} }, { headers: { authorization: 'Bearer pogresna' } }, {}]) {
      const { res, out } = fakeResponse()
      await handler(req, res)
      expect(out.status).toBe(401)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('čita sve tabele tajnim ključem i šalje email sa dva priloga', async () => {
    const calls: { url: string; init: any }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      calls.push({ url, init })
      if (url.startsWith('https://api.resend.com')) return { ok: true, status: 200, text: async () => '{}' }
      const table = url.match(/rest\/v1\/(\w+)/)![1]
      return { ok: true, status: 200, json: async () => (table === 'vehicles' ? vehicles : table === 'expenses' ? expenses : []) }
    }))
    const { res, out } = fakeResponse()
    await handler(cron, res)
    expect(out.status).toBe(200)
    expect(out.body).toEqual({ ok: true, vehicles: 2, expenses: 2 })

    const reads = calls.filter((c) => c.url.includes('/rest/v1/'))
    expect(reads.map((c) => c.url.match(/rest\/v1\/(\w+)/)![1])).toEqual(['vehicles', 'expenses', 'reminders', 'drivers', 'driver_vehicles', 'fuel_prices'])
    expect(reads[0].url.startsWith('https://abc.supabase.co/rest/v1/')).toBe(true)
    expect(reads.every((c) => c.init.headers.apikey === 'sb_secret_test')).toBe(true)

    const mail = calls.find((c) => c.url.startsWith('https://api.resend.com'))!
    expect(mail.init.headers.Authorization).toBe('Bearer re_test')
    const body = JSON.parse(mail.init.body)
    expect(body.to).toEqual(['vlasnik@primer.rs'])
    expect(body.attachments.map((a: any) => a.filename.replace(/\d{4}-\d{2}-\d{2}/, 'D'))).toEqual(['svi-troskovi-D.csv', 'rezervna-kopija-D.json'])
    const json = JSON.parse(Buffer.from(body.attachments[1].content, 'base64').toString('utf8'))
    expect(json.vehicles).toHaveLength(2)
    expect(json.expenses[0].id).toBe('e1')
    // tajni ključevi ne odlaze u email
    expect(mail.init.body).not.toContain('sb_secret_test')
    expect(mail.init.body).not.toContain('tajna-rec')
  })

  it('čita i tabele sa više od 1.000 redova', async () => {
    const big = Array.from({ length: 1000 }, (_, i) => ({ ...expenses[0], id: `x${i}` }))
    const offsets: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.startsWith('https://api.resend.com')) return { ok: true, status: 200, text: async () => '{}' }
      if (url.includes('/expenses')) {
        offsets.push(url.match(/offset=(\d+)/)![1])
        return { ok: true, status: 200, json: async () => (url.includes('offset=0') ? big : [expenses[1]]) }
      }
      return { ok: true, status: 200, json: async () => (url.includes('/vehicles') ? vehicles : []) }
    }))
    const { res, out } = fakeResponse()
    await handler(cron, res)
    expect(offsets).toEqual(['0', '1000'])
    expect(out.body.expenses).toBe(1001)
  })

  it('javlja grešku kad baza ili slanje emaila ne uspe', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}), text: async () => 'no' })))
    const a = fakeResponse()
    await handler(cron, a.res)
    expect(a.out.status).toBe(502)
    expect(a.out.body.error).toContain('vehicles')

    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.startsWith('https://api.resend.com') ? { ok: false, status: 403, text: async () => 'domain not verified' } : { ok: true, status: 200, json: async () => [] }))
    const b = fakeResponse()
    await handler(cron, b.res)
    expect(b.out.status).toBe(502)
    expect(b.out.body.error).toContain('domain not verified')
  })

  it('CSV: srpski zapis, sati sa decimalom, formule su obezvređene', () => {
    const lines = buildCsv(vehicles, expenses).split('\r\n')
    expect(lines[0].charCodeAt(0)).toBe(0xfeff)
    expect(lines[1]).toBe('02.10.2026;Iveco;VA-225-EB;Gorivo;40054,50;300900;km;178,00;Da;;Marko')
    expect(lines[2]).toBe('03.10.2026;Linde;;Ostalo;;4321,5;h;;;"\'=SUM(A1); ""test""";')
  })
})

describe('rezervna kopija iz aplikacije i pregled flote', () => {
  const v1: Vehicle = { id: 'v1', name: 'Iveco', plate: 'VA-225-EB', fuel_type: 'Dizel', meter_unit: 'km', initial_odometer: 300000, purchase_date: null, purchase_price: null, amort_years: null }
  const v2: Vehicle = { ...v1, id: 'v2', name: 'MAN', plate: null, initial_odometer: 100000 }
  const e = (p: Partial<Expense>): Expense => ({
    id: Math.random().toString(36), vehicle_id: 'v1', expense_date: '2026-10-02', category: 'gorivo', amount: null, odometer: null, liters: null,
    full_tank: null, note: null, driver_id: null, driver_name: null, created_at: '2026-10-02T08:00:00Z', ...p,
  })
  const list = [
    e({ odometer: 300900, liters: 180, full_tank: true }), // bez iznosa: 180 x 200 = 36.000
    e({ category: 'putarina', amount: 4000, expense_date: '2026-10-03' }),
    e({ vehicle_id: 'v2', odometer: 100500, liters: 100, full_tank: true, amount: 21000 }),
    e({ vehicle_id: 'v2', category: 'servis', amount: null, note: 'ulje' }),
  ]
  const prices = [{ id: 'p', fuel_type: 'Dizel' as const, valid_from: '2026-09-28', price: 200 }]
  const NOW = new Date(2026, 9, 5, 12)

  it('pregled flote: svako vozilo sa svojim brojevima, najskuplje prvo, zbir na kraju', () => {
    const rows = fleetRows([v2, v1], list, prices, 'mesec', NOW)
    expect(rows.map((r) => r.vehicle.name)).toEqual(['Iveco', 'MAN'])
    expect(rows[0].summary.total).toBe(40000)
    expect(rows[0].summary.usage).toBe(900)
    expect(rows[0].summary.fuel!.per100).toBeCloseTo(20, 10)
    expect(rows[1].summary.total).toBe(21000)
    expect(rows[1].summary.pending).toBe(1)
    const t = fleetTotals(rows)
    expect(t.total).toBe(61000)
    expect(t.usage).toBe(1400)
    expect(t.costPerUnit).toBeCloseTo(61000 / 1400, 10)
    expect(t.pending).toBe(1)
  })

  it('vozilo bez unosa ostaje u pregledu sa nulom', () => {
    const rows = fleetRows([v1, v2], list.filter((x) => x.vehicle_id === 'v1'), prices, 'mesec', NOW)
    expect(rows[1].summary.total).toBe(0)
    expect(rows[1].summary.costPerUnit).toBeNull()
    expect(fleetTotals(rows).costPerUnit).toBeCloseTo(40000 / 900, 10)
  })

  it('tabela svih troškova: sva vozila, obračunat iznos označen', () => {
    const lines = buildFleetCsv({ vehicles: [v2, v1], expenses: list, fuelPrices: prices }).split('\r\n')
    expect(lines).toHaveLength(6) // zaglavlje + 4 reda + prazan kraj
    expect(lines[1]).toBe('02.10.2026;Iveco;VA-225-EB;Gorivo;36000,00;300900;km;180,00;Da;;;200,00;Da')
    expect(lines[3].startsWith('02.10.2026;MAN;;Gorivo;21000,00;100500;km;100,00;Da;;;210,00;')).toBe(true)
  })

  it('rezervna kopija sadrži sve, a obračunate iznose ne upisuje kao prave', () => {
    const withCalc = [{ ...list[0], amount: 36000, calc: { price: 200, from: '2026-09-28' } }]
    const json = JSON.parse(buildBackupJson({ vehicles: [v1], expenses: withCalc, reminders: [], drivers: [], fuelPrices: prices }, NOW))
    expect(json.version).toBe(1)
    expect(json.vehicles[0].name).toBe('Iveco')
    expect(json.fuel_prices).toHaveLength(1)
    expect(json.expenses[0].calc).toBeUndefined()
  })

  it('unosi koji čekaju slanje podižu poslednju kilometražu (odbijeni se ne računaju)', () => {
    const entry = (vehicle_id: string, odometer: number | null) => ({ id: 'x', vehicle_id, expense_date: '2026-10-02', category: 'gorivo' as const, amount: null, odometer, liters: 10, full_tank: true, note: null })
    expect(queuedMeters([
      { entry: entry('v1', 1000), label: '' }, { entry: entry('v1', 1200), label: '' }, { entry: entry('v1', 9999), label: '', error: 'odbijeno' },
      { entry: entry('v2', null), label: '' },
    ])).toEqual({ v1: 1200 })
  })
})
