import type { DriverEntry } from './api'
import { storage } from './storage'
import type { DriverSession } from './types'

/**
 * Rad vozača bez interneta. Unos koji ne može da se pošalje ostaje na telefonu i šalje se kad se veza vrati.
 * PIN se nikad ne čuva: slanje ide tek kad je vozač prijavljen, sa PIN-om koji je tada ukucao.
 */
export interface PendingEntry {
  entry: DriverEntry
  /** kratak opis za prikaz vozaču (njegov sopstveni unos) */
  label: string
  /** razlog zašto ga je server odbio; takav unos čeka da ga vozač obriše */
  error?: string
}

const queueKey = (code: string): string => `vozila:outbox:${code}`
const sessionKey = (code: string): string => `vozila:driver-session:${code}`

function read<T>(key: string): T | null {
  try {
    const raw = storage.get(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export const outbox = {
  list(code: string): PendingEntry[] {
    const list = read<PendingEntry[]>(queueKey(code))
    return Array.isArray(list) ? list : []
  },
  save(code: string, list: PendingEntry[]): void {
    if (list.length === 0) storage.remove(queueKey(code))
    else storage.set(queueKey(code), JSON.stringify(list))
  },
  /** Poslednji uspešno učitan spisak vozila ovog vozača (da može da upisuje i kad nema interneta). */
  cachedSession(code: string): DriverSession | null {
    const s = read<DriverSession>(sessionKey(code))
    return s && typeof s.name === 'string' && Array.isArray(s.vehicles) ? s : null
  },
  cacheSession(code: string, session: DriverSession): void {
    storage.set(sessionKey(code), JSON.stringify(session))
  },
}

/** Najveća vrednost brojača po vozilu među unosima koji čekaju slanje. */
export function queuedMeters(list: PendingEntry[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const { entry, error } of list) {
    if (error || entry.odometer === null) continue
    out[entry.vehicle_id] = Math.max(out[entry.vehicle_id] ?? 0, entry.odometer)
  }
  return out
}
