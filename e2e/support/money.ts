import { randomUUID } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import type { BrowserContext, Page } from '@playwright/test'
import { api, createHousehold, createInvite, db, signUp } from './test.ts'

/** A calendar day in Zurich, as many days from today as given. */
export function day(offset = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date())
  const date = new Date(`${today}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

interface Person {
  page: Page
  context: BrowserContext
  /** The id of the membership. */
  id: string
}

/** Anna (admin), Ben and Caro, who have all lived there since the beginning of 2026. */
export async function flat(page: Page, newPerson: () => Promise<Page>) {
  const context = page.context()
  await signUp(context, 'Anna')
  const { id: hid, me } = await createHousehold(context, 'WG Sonnenweg')
  const { code } = await createInvite(context, hid)
  const join = async (name: string): Promise<Person> => {
    const other = await newPerson()
    await signUp(other.context(), name)
    const joined = await api<{ me: { id: string } }>(other.context(), 'POST', `/invites/${code}/accept`)
    return { page: other, context: other.context(), id: joined.me.id }
  }
  const anna: Person = { page, context, id: me.id }
  const ben = await join('Ben')
  const caro = await join('Caro')
  await db(`update memberships set joined_on = '2026-01-01' where household_id = $1`, [hid])
  const url = (path = '') => `/h/${hid}${path}`

  const expense = (payer: Person, amount: number, description: string, more: object = {}) =>
    api<{ id: string; version: number }>(payer.context, 'POST', `/households/${hid}/expenses`, {
      id: randomUUID(),
      date: day(-10),
      description,
      amount,
      payerId: payer.id,
      split: { mode: 'equal', memberIds: [anna.id, ben.id, caro.id] },
      ...more,
    })
  /** Caro -45.00, Ben +30.00, Anna +15.00 */
  const caroOwes = async () => {
    await expense(ben, 7500, 'Wocheneinkauf')
    await expense(anna, 6000, 'Strom')
  }
  const moveOut = (person: Person, leftOn = day(-1)) =>
    api(context, 'PUT', `/households/${hid}/members/${person.id}/exit`, { leftOn })
  const balances = async () => {
    const result = await api<{ balances: { memberId: string; balance: number }[] }>(context, 'GET', `/households/${hid}/balances`)
    const of = ({ id }: Person) => result.balances.find(({ memberId }) => memberId === id)?.balance ?? 0
    return [of(anna), of(ben), of(caro)]
  }
  return { hid, url, anna, ben, caro, expense, caroOwes, moveOut, balances }
}

/** A plain picture of the given size, large enough on disk when `noisy`. */
export function png(width: number, height: number, noisy = false): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const frame = Buffer.alloc(8)
    frame.writeUInt32BE(data.length)
    frame.writeUInt32BE(crc(body), 4)
    return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 2], 8)
  const pixels = Buffer.alloc((width * 3 + 1) * height, 200)
  for (let i = 0; i < pixels.length; i++) if (noisy) pixels[i] = (Math.random() * 256) | 0
  for (let y = 0; y < height; y++) pixels[y * (width * 3 + 1)] = 0
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

function crc(data: Buffer): number {
  let value = 0xffffffff
  for (const byte of data) {
    value ^= byte
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  }
  return (value ^ 0xffffffff) >>> 0
}

export const photo = (name: string, buffer = png(60, 80)) => ({ name, mimeType: 'image/png', buffer })
