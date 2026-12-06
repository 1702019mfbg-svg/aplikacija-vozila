// Vercel funkcija: jednom nedeljno (vidi "crons" u vercel.json) čita sve podatke iz Supabase-a
// i šalje ih vlasniku emailom, kao rezervnu kopiju (JSON za vraćanje podataka + tabela za Excel).
//
// Podešava se na Vercel-u (Settings → Environment Variables):
//   SUPABASE_SERVICE_ROLE_KEY  tajni ključ baze (Supabase → Project Settings → API Keys → secret / service_role)
//   RESEND_API_KEY             ključ servisa za slanje emaila (resend.com, besplatno)
//   BACKUP_EMAIL               adresa na koju stiže kopija (ista kojom ste se prijavili na Resend)
//   CRON_SECRET                bilo koja duga lozinka; Vercel je sam šalje uz zakazani poziv
// Tajni ključ baze postoji samo ovde, na serveru. Nikad ne ulazi u aplikaciju na telefonu.

const TABLES = ['vehicles', 'expenses', 'reminders', 'drivers', 'driver_vehicles', 'fuel_prices']
const PAGE = 1000

const LABELS = {
  gorivo: 'Gorivo', servis: 'Servis i delovi', gume: 'Gume', registracija: 'Registracija', tehnicki: 'Tehnički pregled',
  osiguranje: 'Osiguranje', putarina: 'Putarina', parking: 'Parking', pranje: 'Pranje vozila', kazne: 'Kazne',
  vanredni: 'Vanredni trošak', ostalo: 'Ostalo',
}

async function readTable(url, key, table) {
  const rows = []
  for (let offset = 0; ; offset += PAGE) {
    const res = await fetch(`${url}/rest/v1/${table}?select=*&limit=${PAGE}&offset=${offset}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`Čitanje tabele ${table} nije uspelo (${res.status}).`)
    const page = await res.json()
    rows.push(...page)
    if (page.length < PAGE) return rows
  }
}

// Tekst koji počinje sa = + - @ Excel bi izvršio kao formulu; dodajemo apostrof ispred.
const safeText = (s) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s)
const cell = (v) => (/[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
const num = (n, decimals) => (n === null || n === undefined ? '' : Number(n).toFixed(decimals).replace('.', ','))
const date = (iso) => iso.slice(0, 10).split('-').reverse().join('.')

export function buildCsv(vehicles, expenses) {
  const byId = new Map(vehicles.map((v) => [v.id, v]))
  const header = ['Datum', 'Vozilo', 'Registracija', 'Vrsta', 'Iznos (RSD)', 'Brojač', 'Jedinica', 'Litara', 'Pun rezervoar', 'Napomena', 'Uneo']
  const sorted = [...expenses].sort(
    (a, b) =>
      (byId.get(a.vehicle_id)?.name ?? '').localeCompare(byId.get(b.vehicle_id)?.name ?? '', 'sr') ||
      a.expense_date.localeCompare(b.expense_date) ||
      String(a.created_at).localeCompare(String(b.created_at)),
  )
  const rows = sorted.map((e) => {
    const v = byId.get(e.vehicle_id)
    return [
      date(e.expense_date),
      safeText(v?.name ?? ''),
      safeText(v?.plate ?? ''),
      LABELS[e.category] ?? e.category,
      num(e.amount, 2),
      num(e.odometer, v?.meter_unit === 'h' ? 1 : 0),
      e.odometer !== null && e.odometer !== undefined ? (v?.meter_unit ?? '') : '',
      num(e.liters, 2),
      e.category === 'gorivo' ? (e.full_tank ? 'Da' : 'Ne') : '',
      safeText(String(e.note ?? '').replace(/\s+/g, ' ').trim()),
      safeText(e.driver_name ?? ''),
    ]
  })
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n'
}

export default async function handler(request, response) {
  response.setHeader('Cache-Control', 'no-store')

  const env = (name) => (process.env[name] || '').trim()
  const url = env('VITE_SUPABASE_URL').replace(/\/+$/, '')
  const required = { VITE_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: env('SUPABASE_SERVICE_ROLE_KEY'), RESEND_API_KEY: env('RESEND_API_KEY'), BACKUP_EMAIL: env('BACKUP_EMAIL'), CRON_SECRET: env('CRON_SECRET') }
  const missing = Object.keys(required).filter((k) => !required[k])
  if (missing.length > 0) {
    return response.status(500).json({ ok: false, error: `Rezervna kopija nije podešena. Na Vercel-u nedostaje: ${missing.join(', ')}.` })
  }
  // Slanje pokreće samo Vercel-ov zakazani posao (on šalje CRON_SECRET), ne bilo ko sa interneta.
  if ((request.headers?.authorization || '') !== `Bearer ${required.CRON_SECRET}`) {
    return response.status(401).json({ ok: false, error: 'Nije dozvoljeno.' })
  }

  try {
    const data = {}
    for (const table of TABLES) data[table] = await readTable(url, required.SUPABASE_SERVICE_ROLE_KEY, table)
    const today = new Date().toISOString().slice(0, 10)
    const json = JSON.stringify({ app: 'troskovi-vozila', version: 1, created_at: new Date().toISOString(), ...data }, null, 1)
    const csv = buildCsv(data.vehicles, data.expenses)
    const base64 = (text) => Buffer.from(text, 'utf8').toString('base64')

    const mail = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${required.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'Troškovi vozila <onboarding@resend.dev>',
        to: [required.BACKUP_EMAIL],
        subject: `Rezervna kopija: Troškovi vozila (${date(today)})`,
        text:
          `U prilogu je nedeljna rezervna kopija podataka iz aplikacije Troškovi vozila.\n\n` +
          `Vozila i mašine: ${data.vehicles.length}\nTroškovi: ${data.expenses.length}\nPodsetnici: ${data.reminders.length}\nVozači: ${data.drivers.length}\n\n` +
          `- svi-troskovi-${today}.csv otvara se u Excel-u.\n` +
          `- rezervna-kopija-${today}.json sadrži sve podatke i služi za vraćanje ako se baza izgubi.\n\n` +
          `Sačuvajte ovaj email. Ne treba ništa da radite.`,
        attachments: [
          { filename: `svi-troskovi-${today}.csv`, content: base64(csv) },
          { filename: `rezervna-kopija-${today}.json`, content: base64(json) },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!mail.ok) {
      return response.status(502).json({ ok: false, error: `Slanje emaila nije uspelo (${mail.status}): ${(await mail.text()).slice(0, 300)}` })
    }
    return response.status(200).json({ ok: true, vehicles: data.vehicles.length, expenses: data.expenses.length })
  } catch (error) {
    return response.status(502).json({ ok: false, error: String(error?.message ?? error).slice(0, 300) })
  }
}
