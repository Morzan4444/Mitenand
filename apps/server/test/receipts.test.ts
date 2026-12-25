import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import pg from 'pg'
import sharp from 'sharp'
import { createSession } from '../src/auth/sessions.js'
import { households, memberships, receipts } from '../src/db/schema.js'
import { removeOrphanedFiles } from '../src/receipts/store.js'
import { recountStorage } from '../src/receipts/usage.js'
import { uploadDeadline } from '../src/receipts/upload.js'
import { createHousehold, createTestApp, createUser } from './helpers.js'

const MB = 1024 * 1024
const GB = 1024 * MB
const START = new Date('2027-01-10T12:00:00Z')
const TODAY = '2027-01-10'

let t: Awaited<ReturnType<typeof createTestApp>>
let uploadDir: string

beforeAll(async () => {
  uploadDir = await mkdtemp(join(tmpdir(), 'receipts-'))
  t = await createTestApp({ now: START, env: { UPLOAD_DIR: uploadDir } })
})
afterAll(async () => {
  await t?.close()
  await rm(uploadDir, { recursive: true })
})
beforeEach(() => {
  t.setNow(START)
  t.config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD = 250
  t.config.LIMIT_RECEIPT_GB_TOTAL = 20
})

type Name = 'Anna' | 'Ben' | 'Caro'

/** Left half red, right half blue. */
const picture = (width = 60, height = 40) =>
  sharp({ create: { width, height, channels: 3, background: 'red' } }).composite([
    { input: { create: { width: width / 2, height, channels: 3, background: 'blue' } }, left: width / 2, top: 0 },
  ])

/** Hardly compressible, so that the stored file has a noticeable size. */
const noise = () =>
  sharp(randomBytes(300 * 300 * 3), { raw: { width: 300, height: 300, channels: 3 } })
    .png()
    .toBuffer()

async function multipart(file: Buffer, { name = 'beleg.jpg', type = 'image/jpeg' } = {}) {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(file)], { type }), name)
  const encoded = new Response(form)
  return {
    headers: { 'content-type': encoded.headers.get('content-type')! },
    payload: Buffer.from(await encoded.arrayBuffer()),
  }
}

async function setUp() {
  const { householdId, members } = await createHousehold(t.app, ['Anna', 'Ben', 'Caro'])
  await t.db.update(memberships).set({ joinedOn: '2027-01-01' }).where(eq(memberships.householdId, householdId))
  const base = `/api/v1/households/${householdId}`
  const call = (method: 'GET' | 'POST' | 'DELETE', path: string, as: Name = 'Anna', payload?: object) =>
    t.app.inject({ method, url: base + path, headers: members[as].headers, ...(payload && { payload }) })
  const add = async (path: string, payload: object) => {
    const id = randomUUID()
    const res = await call('POST', path, 'Anna', { id, date: TODAY, amount: 100, ...payload })
    expect(res.statusCode).toBe(201)
    return id
  }
  const payerId = members.Anna.membershipId
  const memberIds = [payerId, members.Ben.membershipId]
  const addExpense = () => add('/expenses', { description: 'Einkauf', payerId, split: { mode: 'equal', memberIds } })
  const upload = async (
    entryId: string,
    file: Buffer,
    { as = 'Anna', id = randomUUID(), ...part }: { as?: Name; id?: string; name?: string; type?: string } = {},
  ) => {
    const { headers, payload } = await multipart(file, part)
    return t.app.inject({
      method: 'POST',
      url: `${base}/entries/${entryId}/receipts?id=${id}`,
      headers: { ...members[as].headers, ...headers },
      payload,
    })
  }
  return {
    householdId,
    members,
    base,
    call,
    addExpense,
    addPayment: () => add('/payments', { payerId, toId: members.Ben.membershipId }),
    upload,
    async uploaded(entryId: string, as: Name = 'Anna') {
      const res = await upload(entryId, await picture().jpeg().toBuffer(), { as })
      expect([res.statusCode, res.body]).toEqual([201, expect.any(String)])
      return res.json().id as string
    },
    /** Pretends that so many bytes are in use already. */
    async occupy(entryId: string, bytes: number) {
      const createdBy = members.Anna.membershipId
      const row = { id: randomUUID(), householdId, entryId, fileId: randomUUID(), bytes, createdBy, createdAt: START }
      await t.db.insert(receipts).values(row)
    },
    rows: () => t.db.select().from(receipts).where(eq(receipts.householdId, householdId)),
    files: () => readdir(join(uploadDir, householdId)).catch(() => []),
    leave: (name: Name, closedAt: Date | null) =>
      t.db
        .update(memberships)
        .set({ leftOn: '2027-01-09', closedAt })
        .where(eq(memberships.id, members[name].membershipId)),
  }
}

type Household = Awaited<ReturnType<typeof setUp>>
type Response_ = Awaited<ReturnType<Household['call']>>
const code = (res: Response_) => [res.statusCode, res.json().error?.code]

/** An upload over a real connection whose body is written by hand. */
async function openUpload(wg: Household, entryId: string) {
  if (!t.app.server.listening) await t.app.listen({ port: 0, host: '127.0.0.1' })
  const req = httpRequest({
    port: (t.app.server.address() as AddressInfo).port,
    method: 'POST',
    path: `${wg.base}/entries/${entryId}/receipts?id=${randomUUID()}`,
    headers: { ...wg.members.Anna.headers, 'content-type': 'multipart/form-data; boundary=x' },
  })
  req.on('error', () => {})
  const closed = new Promise<void>((resolve) => req.on('close', resolve))
  return { req, closed }
}
const PART_START = '--x\r\ncontent-disposition: form-data; name="file"; filename="a.jpg"\r\n\r\n'

async function expectNothingStored(wg: Household) {
  expect(await wg.rows()).toEqual([])
  expect(await wg.files()).toEqual([])
}

describe('Hochladen', () => {
  test('JPEG mit Standort und Drehung: verkleinertes, gedrehtes WebP ohne Metadaten', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const original = await picture(3000, 1000)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExifMerge({ IFD0: { Make: 'Testkamera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '47/1 22/1 0/1' } })
      .toBuffer()
    const before = await sharp(original).metadata()
    expect(before).toMatchObject({ format: 'jpeg', width: 3000, height: 1000, orientation: 6 })
    expect(before.exif?.includes('Testkamera')).toBe(true)

    const id = randomUUID()
    const res = await wg.upload(entryId, original, { id })
    expect([res.statusCode, res.json()]).toEqual([
      201,
      { id, entryId, createdBy: wg.members.Anna.membershipId, createdAt: START.toISOString() },
    ])

    const photo = await wg.call('GET', `/receipts/${id}`, 'Ben')
    expect(photo.statusCode).toBe(200)
    expect(photo.headers).toMatchObject({
      'content-type': 'image/webp',
      'content-length': String(photo.rawPayload.length),
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
    })
    expect(photo.headers['cache-control']).toBe('private, no-cache')
    const after = await sharp(photo.rawPayload).metadata()
    expect(after).toMatchObject({ format: 'webp', width: 667, height: 2000 })
    for (const key of ['exif', 'xmp', 'iptc', 'icc', 'orientation'] as const) expect(after[key]).toBeUndefined()
    // Turned clockwise, the left side is on top.
    const { data } = await sharp(photo.rawPayload).raw().toBuffer({ resolveWithObject: true })
    expect(data[0]).toBeGreaterThan(200)
    expect(data.at(-1)).toBeGreaterThan(200)

    const [row] = await wg.rows()
    expect(row?.bytes).toBe(photo.rawPayload.length)
    // The name on disk is not the id that the client chose.
    expect(row?.fileId).not.toBe(id)
    expect(await wg.files()).toEqual([`${row?.fileId}.webp`])
  })

  test.each([
    ['PNG', () => picture().png().toBuffer()],
    ['WebP', () => picture().webp().toBuffer()],
  ])('%s unter falschem Namen und Typ wird am Inhalt erkannt; Kleines wird nicht vergrössert', async (_, create) => {
    const wg = await setUp()
    const id = randomUUID()
    const res = await wg.upload(await wg.addExpense(), await create(), { id, name: '../../a.txt', type: 'text/html' })
    expect(res.statusCode).toBe(201)
    const photo = await wg.call('GET', `/receipts/${id}`)
    expect(photo.headers['content-type']).toBe('image/webp')
    expect(await sharp(photo.rawPayload).metadata()).toMatchObject({ format: 'webp', width: 60, height: 40 })
  })

  test('von einem bewegten Bild bleibt das erste', async () => {
    const wg = await setUp()
    const frames = await Promise.all(['red', 'blue'].map((background) =>
      sharp({ create: { width: 20, height: 20, channels: 3, background } }).png().toBuffer()))
    const animated = await sharp(frames, { join: { animated: true } }).webp().toBuffer()
    expect((await sharp(animated).metadata()).pages).toBe(2)
    const id = randomUUID()
    expect((await wg.upload(await wg.addExpense(), animated, { id })).statusCode).toBe(201)
    const photo = (await wg.call('GET', `/receipts/${id}`)).rawPayload
    const meta = await sharp(photo).metadata()
    expect([meta.width, meta.height, meta.pages ?? 1]).toEqual([20, 20, 1])
    expect((await sharp(photo).raw().toBuffer())[0]).toBeGreaterThan(200)
  })

  const heic = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypheic\0\0\0\0mif1heic'),
    randomBytes(200),
  ])
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>')
  test.each<[string, () => Promise<Buffer> | Buffer]>([
    ['Textdatei mit Endung .jpg', () => Buffer.from('kein Bild')],
    ['leere Datei', () => Buffer.alloc(0)],
    ['HEIC', () => heic],
    ['AVIF', () => picture().avif().toBuffer()],
    ['SVG', () => svg],
    ['GIF', () => picture().gif().toBuffer()],
    ['TIFF', () => picture().tiff().toBuffer()],
    ['abgeschnittenes JPEG', async () => (await picture(800, 800).jpeg().toBuffer()).subarray(0, 1500)],
    ['abgeschnittenes PNG', async () => (await noise()).subarray(0, 5000)],
    ['abgeschnittenes PNG mit Zeilensprung', async () => (await sharp(await noise()).png({ progressive: true }).toBuffer()).subarray(0, 5000)],
    ['abgeschnittenes WebP', async () => (await sharp(await noise()).webp().toBuffer()).subarray(0, 5000)],
    ['genau 10 MB, aber kein Bild', () => Buffer.alloc(10 * MB, 'x')],
  ])('%s: 415', async (_, create) => {
    const wg = await setUp()
    expect(code(await wg.upload(await wg.addExpense(), await create()))).toEqual([415, 'UNSUPPORTED_IMAGE'])
    await expectNothingStored(wg)
  })

  test.each([
    ['ein Byte über 10 MB', 10 * MB + 1],
    ['weit über 10 MB', 12 * MB],
  ])('%s: 413', async (_, size) => {
    const wg = await setUp()
    expect(code(await wg.upload(await wg.addExpense(), Buffer.alloc(size)))).toEqual([413, 'PAYLOAD_TOO_LARGE'])
    await expectNothingStored(wg)
  })

  test('über 51 Megapixel: 400', async () => {
    const wg = await setUp()
    const huge = await sharp({ create: { width: 10_000, height: 5_101, channels: 3, background: 'red' } })
      .png()
      .toBuffer()
    expect(huge.length).toBeLessThan(MB)
    expect(code(await wg.upload(await wg.addExpense(), huge))).toEqual([400, 'IMAGE_TOO_LARGE'])
    await expectNothingStored(wg)
  })

  test('ohne Datei: 400; ohne Formular: 415; ohne ID: 400', async () => {
    const wg = await setUp()
    const url = `${wg.base}/entries/${await wg.addExpense()}/receipts`
    const { headers } = wg.members.Anna
    const form = new FormData()
    form.append('note', 'x')
    const encoded = new Response(form)
    const fieldOnly = await t.app.inject({
      method: 'POST',
      url: `${url}?id=${randomUUID()}`,
      headers: { ...headers, 'content-type': encoded.headers.get('content-type')! },
      payload: Buffer.from(await encoded.arrayBuffer()),
    })
    expect(code(fieldOnly)).toEqual([400, 'FILE_MISSING'])
    const json = await t.app.inject({ method: 'POST', url: `${url}?id=${randomUUID()}`, headers, payload: {} })
    expect(code(json)).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE'])
    const part = await multipart(await picture().png().toBuffer())
    const withoutId = await t.app.inject({
      method: 'POST',
      url,
      headers: { ...headers, ...part.headers },
      payload: part.payload,
    })
    expect(code(withoutId)).toEqual([400, 'VALIDATION_ERROR'])
    await expectNothingStored(wg)
  })

  test('eine endlose Anfrage wird abgebrochen und hinterlässt nichts', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const { req, closed } = await openUpload(wg, entryId)
    let sent = 0
    req.write(PART_START)
    const chunk = Buffer.alloc(256 * 1024)
    while (!req.destroyed && sent < 200 * MB) {
      sent += chunk.length
      if (!req.write(chunk)) await Promise.race([once(req, 'drain').catch(() => {}), closed])
    }
    expect(req.destroyed).toBe(true)
    await closed
    await vi.waitFor(() => expectNothingStored(wg))
  })

  test('bricht die Verbindung vor dem Empfang ab, bleiben weder Platz noch Datei belegt', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const other = new pg.Client({ connectionString: t.config.DATABASE_URL })
    await other.connect()
    onTestFinished(() => other.end())
    // Holds back the checks that come before the upload is read.
    await other.query('begin; lock table receipts in access exclusive mode')
    const uploads = await Promise.all(Array.from({ length: 10 }, () => openUpload(wg, entryId)))
    for (const { req } of uploads) req.write(PART_START + 'x')
    await vi.waitFor(async () => {
      const { rows } = await other.query(
        `select from pg_locks where relation = 'receipts'::regclass and not granted
         and database = (select oid from pg_database where datname = current_database())`,
      )
      // The others wait until these are done, see operations/slots.ts.
      expect(rows).toHaveLength(3)
    })
    for (const { req } of uploads) req.destroy()
    await vi.waitFor(async () => {
      const open = await new Promise((resolve) => t.app.server.getConnections((_, count) => resolve(count)))
      expect(open).toBe(0)
    })
    await other.query('rollback')
    await vi.waitFor(() => wg.uploaded(entryId))
    await vi.waitFor(async () => expect(await wg.files()).toHaveLength(1))
  })

  test('stockende Uploads halten die übrigen Anfragen der Person nicht auf', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const uploads = await Promise.all(Array.from({ length: 5 }, () => openUpload(wg, entryId)))
    for (const { req } of uploads) req.write(PART_START + 'x')
    // All of them have begun, which takes a place for a moment.
    await vi.waitFor(async () => expect(await wg.files()).toHaveLength(5))
    const { headers } = wg.members.Anna
    const loaded = await Promise.all(Array.from({ length: 8 }, () => t.app.inject({ url: wg.base, headers })))
    expect(loaded.map((res) => res.statusCode)).toEqual(Array(8).fill(200))
    for (const { req } of uploads) req.destroy()
    await vi.waitFor(() => expectNothingStored(wg))
  })

  test('stockende Uploads enden nach der Frist und geben Platz und Datei frei', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const { ms } = uploadDeadline
    expect(ms).toBe(3 * 60_000)
    onTestFinished(() => {
      uploadDeadline.ms = ms
    })
    uploadDeadline.ms = 300
    const uploads = await Promise.all(Array.from({ length: 10 }, () => openUpload(wg, entryId)))
    // Some stop within the file, others before it.
    const answers = uploads.map(async ({ req, closed }, i) => {
      req.write(i % 2 ? PART_START + 'x' : '--x')
      const [res] = await once(req, 'response')
      const body = JSON.parse(Buffer.concat(await res.toArray()).toString())
      await closed
      return [res.statusCode, body.error.code, res.headers.connection]
    })
    expect(await Promise.all(answers)).toEqual(answers.map(() => [408, 'UPLOAD_TIMEOUT', 'close']))
    await vi.waitFor(() => expectNothingStored(wg))
    uploadDeadline.ms = ms
    await wg.uploaded(entryId)
  })

  test('Fotos mit 8160 x 6144 Pixeln gehen, mit 16 Bit pro Farbe nur halb so viele', async () => {
    const wg = await setUp()
    const create = (width: number, height: number, channels: 3 | 4) =>
      sharp({ create: { width, height, channels, background: { r: 200, g: 0, b: 0, alpha: 0.5 } } })
    // The largest format that phones commonly use.
    const photo = await create(8160, 6144, 3).jpeg().toBuffer()
    expect((await wg.upload(await wg.addExpense(), photo)).statusCode).toBe(201)
    const deep = await create(5_101, 5_000, 4).toColourspace('rgb16').png().toBuffer()
    expect((await sharp(deep).metadata()).depth).toBe('ushort')
    expect(code(await wg.upload(await wg.addExpense(), deep))).toEqual([400, 'IMAGE_TOO_LARGE'])
  })

  test('nur ein unlesbares Bild gilt als solches; Fehler des Servers heissen so und werden protokolliert', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const image = await picture().jpeg().toBuffer()
    const [info, error] = [vi.spyOn(t.app.log, 'info'), vi.spyOn(t.app.log, 'error')]
    // Fastify also reports every request at this level.
    const refused = () => info.mock.calls.map(([first]) => first as unknown).filter((first) => first instanceof Error)
    const toBuffer = vi.spyOn(sharp.prototype, 'toBuffer')
    onTestFinished(() => {
      for (const spy of [info, error, toBuffer]) spy.mockRestore()
    })
    // The messages are those of libvips.
    toBuffer.mockRejectedValueOnce(new Error('timeout: 28% complete\nVipsImage: killed for image "temp-1"'))
    expect(code(await wg.upload(entryId, image))).toEqual([503, 'CONVERSION_TIMEOUT'])
    expect(error).toHaveBeenCalledTimes(1)
    toBuffer.mockRejectedValueOnce(new Error('vips_tracked: out of memory -- size == 47MB'))
    expect(code(await wg.upload(entryId, image))).toEqual([500, 'INTERNAL_ERROR'])
    toBuffer.mockRejectedValueOnce(new Error('VipsJpeg: Insufficient memory (case 4)'))
    expect(code(await wg.upload(entryId, image))).toEqual([500, 'INTERNAL_ERROR'])
    expect(error).toHaveBeenCalledTimes(3)
    expect(refused()).toEqual([])

    expect(code(await wg.upload(entryId, Buffer.from('kein Bild')))).toEqual([415, 'UNSUPPORTED_IMAGE'])
    expect(refused()).toMatchObject([{ cause: { message: expect.stringContaining('unsupported image') } }])
    expect(error).toHaveBeenCalledTimes(3)
    await expectNothingStored(wg)
  })

  test('eine Wiederholung legt kein zweites Foto an, auch nicht gleichzeitig', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const id = randomUUID()
    const image = await picture().jpeg().toBuffer()
    const both = await Promise.all([wg.upload(entryId, image, { id }), wg.upload(entryId, image, { id })])
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 201])
    const again = await wg.upload(entryId, image, { id: id.toUpperCase() })
    expect([again.statusCode, again.json()]).toEqual([200, both[0].json()])
    expect(await wg.rows()).toHaveLength(1)
    expect(await wg.files()).toHaveLength(1)

    expect(code(await wg.upload(await wg.addExpense(), image, { id }))).toEqual([409, 'ID_IN_USE'])
    expect(code(await wg.upload(entryId, image, { id, as: 'Ben' }))).toEqual([409, 'ID_IN_USE'])
    expect(await wg.files()).toHaveLength(1)
  })

  test('Hochladen und Löschen gelten als Aktivität', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const activity = async () =>
      (await t.db.select().from(households).where(eq(households.id, wg.householdId)))[0]?.lastActivityAt
    const at = (hour: number) => new Date(`2027-01-10T${hour}:00:00Z`)
    t.setNow(at(13))
    const id = await wg.uploaded(entryId)
    expect(await activity()).toEqual(at(13))
    t.setNow(at(14))
    await wg.call('DELETE', `/receipts/${id}`)
    expect(await activity()).toEqual(at(14))
  })

  test('scheitert die Datenbank, bleibt keine Datei zurück', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    await t.db.$client.query(`
      create function fail_receipt() returns trigger language plpgsql as $$ begin raise exception 'kaputt'; end $$;
      create constraint trigger fail_receipt after insert on receipts
        deferrable initially deferred for each row execute function fail_receipt()`)
    try {
      expect((await wg.upload(entryId, await picture().jpeg().toBuffer())).statusCode).toBe(500)
    } finally {
      await t.db.$client.query('drop trigger fail_receipt on receipts; drop function fail_receipt()')
    }
    await expectNothingStored(wg)
  })
})

describe('Grenze für den ganzen Server', () => {
  beforeEach(async () => {
    t.config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD = 0
    t.config.LIMIT_RECEIPT_GB_TOTAL = 1
    await t.db.delete(receipts)
  })
  const counted = async () => {
    const { rows } = await t.db.execute<{ bytes: string }>(sql`select receipt_bytes as bytes from storage_usage`)
    return rows.map((row) => Number(row.bytes))
  }
  const stored = async () => (await t.db.select().from(receipts)).reduce((sum, row) => sum + row.bytes, 0)

  test('einmal am Tag wird nachgezählt und eine Abweichung gemeldet, auch während eines Uploads', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())
    const wg = await setUp()
    const entryId = await wg.addExpense()
    await wg.occupy(entryId, 5000)
    await recountStorage(t)
    expect(logged).not.toHaveBeenCalled()

    await t.db.execute(sql`update storage_usage set receipt_bytes = 7`)
    const client = await t.db.$client.connect()
    onTestFinished(() => client.release(true))
    await client.query('begin')
    // Like an upload shortly before its end: its photo is counted, but nobody else can see it yet.
    await client.query(
      `insert into receipts (id, household_id, entry_id, file_id, bytes, created_by, created_at)
       select gen_random_uuid(), household_id, entry_id, gen_random_uuid(), 300, created_by, now()
       from receipts where household_id = $1`,
      [wg.householdId],
    )
    const recounted = recountStorage(t)
    await vi.waitFor(async () => {
      const waiting = sql`
        select from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
      expect((await t.db.execute(waiting)).rows).toHaveLength(1)
    })
    await client.query('commit')
    await recounted
    expect(await counted()).toEqual([5300])
    expect(logged.mock.calls).toEqual([[expect.stringMatching(/307.*5300/)]])
  })

  test('ist sie erreicht, nimmt keine WG mehr Fotos an, alles andere geht', async () => {
    const [full, other] = [await setUp(), await setUp()]
    await full.occupy(await full.addExpense(), GB - 10)
    const entryId = await other.addExpense()
    const refused = await other.upload(entryId, await noise())
    expect(code(refused)).toEqual([409, 'SERVER_STORAGE_FULL'])
    expect(refused.json().error.message).toMatch(/Server/)
    expect(await other.files()).toEqual([])
    expect(await counted()).toEqual([GB - 10])
    await other.addExpense()

    // Without any space left, the upload is not even read.
    await full.occupy(await full.addExpense(), 10)
    expect(code(await other.upload(entryId, Buffer.from('kein Bild')))).toEqual([409, 'SERVER_STORAGE_FULL'])

    t.config.LIMIT_RECEIPT_GB_TOTAL = 0
    expect((await other.upload(entryId, await noise())).statusCode).toBe(201)
  })

  test('gleichzeitige Uploads aus zwei WGs überschreiten sie nicht', async () => {
    const [one, two] = [await setUp(), await setUp()]
    const entryIds = [await one.addExpense(), await two.addExpense()] as const
    const image = await noise()
    expect((await one.upload(entryIds[0], image)).statusCode).toBe(201)
    const { bytes } = (await one.rows())[0]!
    await one.occupy(entryIds[0], GB - bytes - Math.floor(bytes * 1.5))
    // Holds both back until each has its photo ready, so that they really meet at the end.
    const pending = await t.db.transaction(async (tx) => {
      await tx.select().from(households).for('update')
      const both = [one.upload(entryIds[0], image), two.upload(entryIds[1], image)]
      const photos = async () => [...(await one.files()), ...(await two.files())].filter((name) => name.endsWith('.webp'))
      await vi.waitFor(async () => expect(await photos()).toHaveLength(3), 10_000)
      return both
    })
    const codes = (await Promise.all(pending)).map(code)
    expect(codes).toEqual(expect.arrayContaining([[409, 'SERVER_STORAGE_FULL'], [201, undefined]]))
    expect(await stored()).toBeLessThanOrEqual(GB)
    expect(await counted()).toEqual([await stored()])
  })

  test('wer Platz freigibt, während andere hochladen, bringt nichts durcheinander', async () => {
    const wgs = await Promise.all([setUp(), setUp(), setUp()])
    const entryIds = await Promise.all(wgs.map((wg) => wg.addExpense()))
    const image = await picture().jpeg().toBuffer()
    const rounds = wgs.flatMap((wg, i) =>
      Array.from({ length: 4 }, async (_, round) => {
        const res = await wg.upload(entryIds[i]!, image)
        expect(res.statusCode).toBe(201)
        if (round % 2 === 0) expect((await wg.call('DELETE', `/receipts/${res.json().id}`)).statusCode).toBe(204)
      }),
    )
    await Promise.all(rounds)
    expect(await stored()).toBeGreaterThan(0)
    expect(await counted()).toEqual([await stored()])
  })

  test('gelöschte Fotos, Ausgaben und WGs geben den Platz frei', async () => {
    const wg = await setUp()
    const [first, second, third] = [await wg.addExpense(), await wg.addExpense(), await wg.addExpense()]
    const id = await wg.uploaded(first)
    await wg.occupy(second, GB - (await stored()))
    expect(code(await wg.upload(first, await noise()))).toEqual([409, 'SERVER_STORAGE_FULL'])
    expect((await wg.call('DELETE', `/entries/${second}?version=1`)).statusCode).toBe(204)
    expect(await counted()).toEqual([await stored()])
    expect((await wg.upload(third, await noise())).statusCode).toBe(201)
    expect((await wg.call('DELETE', `/receipts/${id}`)).statusCode).toBe(204)
    expect(await counted()).toEqual([await stored()])
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    expect(await counted()).toEqual([0])
  })

  test('eine WG sieht nur die Summe und kann sie nicht ändern', async () => {
    const asApp = (query: ReturnType<typeof sql>) =>
      t.db.transaction(async (tx) => {
        await tx.execute(sql`set local role wgapp_app`)
        return (await tx.execute(query)).rows
      })
    expect(await asApp(sql`select receipt_bytes from storage_usage`)).toHaveLength(1)
    await expect(asApp(sql`update storage_usage set receipt_bytes = 0`)).rejects.toMatchObject({
      cause: { code: '42501' },
    })
  })
})

describe('Grenzen', () => {
  test('ist das Kontingent aufgebraucht: 409, aber Ausgaben ohne Foto gehen weiterhin', async () => {
    t.config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD = 1
    const wg = await setUp()
    const entryId = await wg.addExpense()
    await wg.occupy(entryId, MB - 10)
    expect(code(await wg.upload(entryId, await noise()))).toEqual([409, 'LIMIT_REACHED'])
    expect(await wg.files()).toEqual([])
    await wg.addExpense()

    // Another household has its own quota, and 0 turns it off.
    const other = await setUp()
    await other.uploaded(await other.addExpense())
    t.config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD = 0
    expect((await wg.upload(entryId, await noise())).statusCode).toBe(201)
  })

  test('zwei gleichzeitige Uploads überschreiten das Kontingent nicht', async () => {
    t.config.LIMIT_RECEIPT_MB_PER_HOUSEHOLD = 1
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const image = await noise()
    expect((await wg.upload(entryId, image)).statusCode).toBe(201)
    const { bytes } = (await wg.rows())[0]!
    await wg.occupy(entryId, MB - bytes - Math.floor(bytes * 1.5))
    // Holds both back until each has its photo ready, so that they really meet at the end.
    const results = await t.db.transaction(async (tx) => {
      await tx.select().from(households).where(eq(households.id, wg.householdId)).for('update')
      const both = [wg.upload(entryId, image), wg.upload(entryId, image)]
      await vi.waitFor(async () => {
        expect((await wg.files()).filter((name) => name.endsWith('.webp'))).toHaveLength(3)
      })
      return both
    })
    const codes = (await Promise.all(results)).map(code)
    expect(codes).toEqual(expect.arrayContaining([[409, 'LIMIT_REACHED'], [201, undefined]]))
    expect((await wg.rows()).reduce((sum, row) => sum + row.bytes, 0)).toBeLessThanOrEqual(MB)
    expect(await wg.files()).toHaveLength(2)
  })

  test('höchstens zehn Fotos pro Ausgabe, auch gleichzeitig', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    for (let i = 0; i < 9; i++) await wg.occupy(entryId, 1)
    const image = await picture().jpeg().toBuffer()
    const results = await Promise.all([wg.upload(entryId, image), wg.upload(entryId, image)])
    expect(results.map(code)).toEqual(expect.arrayContaining([[409, 'TOO_MANY_RECEIPTS'], [201, undefined]]))
    expect(await wg.files()).toHaveLength(1)
    await wg.uploaded(await wg.addExpense())
  })

  test('mehr als zehn gleichzeitige Uploads einer Person: 429, danach geht es wieder', async () => {
    const wg = await setUp()
    const image = await picture().jpeg().toBuffer()
    const entries = await Promise.all(Array.from({ length: 20 }, () => wg.addExpense()))
    const results = await Promise.all(entries.map((entryId) => wg.upload(entryId, image)))
    const statuses = results.map((res) => res.statusCode)
    expect(new Set(statuses)).toEqual(new Set([201, 429]))
    expect(await wg.files()).toHaveLength(statuses.filter((status) => status === 201).length)
    await wg.uploaded(entries[0]!)
  })
})

test('der Browser fragt bei jedem Foto nach und lädt es nur einmal; ohne Zugang nützt die Kopie nichts', async () => {
  const wg = await setUp()
  const id = await wg.uploaded(await wg.addExpense())
  const url = `${wg.base}/receipts/${id}`
  const { headers } = wg.members.Ben
  const etag = (await t.app.inject({ url, headers })).headers.etag as string
  expect(etag).toMatch(/^"[\w-]+"$/)
  const again = (known: string, as = headers) => t.app.inject({ url, headers: { ...as, 'if-none-match': known } })
  // A proxy that compresses marks it as weak.
  for (const known of [etag, `W/${etag}`, `"x", ${etag}`]) {
    const res = await again(known)
    expect([res.statusCode, res.body]).toEqual([304, ''])
    expect(res.headers).toMatchObject({ etag, 'cache-control': 'private, no-cache' })
  }
  expect((await again('"x"')).statusCode).toBe(200)
  expect((await again(etag, (await createUser(t.app, 'Fremde')).headers)).statusCode).toBe(404)
  await wg.call('DELETE', `/receipts/${id}`)
  expect((await again(etag)).statusCode).toBe(404)
})

describe('Berechtigungen', () => {
  test('Fremde: 404, und nichts wird gespeichert', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const { headers } = await createUser(t.app, 'Fremde')
    const part = await multipart(await picture().jpeg().toBuffer())
    const url = `${wg.base}/entries/${entryId}/receipts?id=${randomUUID()}`
    const upload = await t.app.inject({ method: 'POST', url, headers: { ...headers, ...part.headers }, payload: part.payload })
    expect(code(upload)).toEqual([404, 'NOT_FOUND'])
    await expectNothingStored(wg)

    const id = await wg.uploaded(entryId)
    for (const method of ['GET', 'DELETE'] as const) {
      const res = await t.app.inject({ method, url: `${wg.base}/receipts/${id}`, headers })
      expect(code(res)).toEqual([404, 'NOT_FOUND'])
      expect(res.headers['cache-control']).toBe('no-store')
    }
    expect(await wg.files()).toHaveLength(1)
  })

  test('über die eigene WG ist nichts aus einer anderen erreichbar', async () => {
    const [own, other] = [await setUp(), await setUp()]
    const entryId = await other.addExpense()
    const id = await other.uploaded(entryId)
    expect(code(await own.call('GET', `/receipts/${id}`))).toEqual([404, 'NOT_FOUND'])
    expect(code(await own.call('DELETE', `/receipts/${id}`))).toEqual([404, 'NOT_FOUND'])
    expect(code(await own.upload(entryId, await noise()))).toEqual([404, 'NOT_FOUND'])
    await expectNothingStored(own)
    // The same id may exist in both, and nothing gives that away.
    expect((await own.upload(await own.addExpense(), await noise(), { id })).statusCode).toBe(201)
    expect(await other.files()).toHaveLength(1)
  })

  test.each<[string, Record<string, string>, number]>([
    ['eigenem', { origin: 'http://localhost:3000' }, 201],
    ['fremdem', { origin: 'https://evil.example' }, 403],
    ['fehlendem', {}, 403],
  ])('Hochladen mit Cookie und %s Origin', async (_, origin, status) => {
    const wg = await setUp()
    const token = await createSession(t.db, wg.members.Anna.userId, START)
    const part = await multipart(await picture().jpeg().toBuffer())
    const res = await t.app.inject({
      method: 'POST',
      url: `${wg.base}/entries/${await wg.addExpense()}/receipts?id=${randomUUID()}`,
      headers: { cookie: `wg_session=${token}`, ...origin, ...part.headers },
      payload: part.payload,
    })
    expect(res.statusCode).toBe(status)
    expect(await wg.files()).toHaveLength(status === 201 ? 1 : 0)
  })

  test('Ausgezogene dürfen weder ansehen noch hochladen', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const id = await wg.uploaded(entryId, 'Ben')
    await wg.leave('Ben', null)
    expect(code(await wg.call('GET', `/receipts/${id}`, 'Ben'))).toEqual([403, 'MOVED_OUT'])
    expect(code(await wg.call('DELETE', `/receipts/${id}`, 'Ben'))).toEqual([403, 'MOVED_OUT'])
    expect(code(await wg.upload(entryId, await noise(), { as: 'Ben' }))).toEqual([403, 'MOVED_OUT'])
    expect(await wg.files()).toHaveLength(1)
  })

  test('löschen dürfen Admins und wer das Foto hochgeladen hat', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const [first, second] = [await wg.uploaded(entryId, 'Ben'), await wg.uploaded(entryId, 'Ben')]
    expect(code(await wg.call('DELETE', `/receipts/${first}`, 'Caro'))).toEqual([403, 'NOT_ALLOWED'])
    expect(await wg.files()).toHaveLength(2)
    expect((await wg.call('DELETE', `/receipts/${first}`, 'Ben')).statusCode).toBe(204)
    expect(await wg.files()).toHaveLength(1)
    expect((await wg.call('DELETE', `/receipts/${second}`, 'Anna')).statusCode).toBe(204)
    await expectNothingStored(wg)
    expect(code(await wg.call('DELETE', `/receipts/${second}`))).toEqual([404, 'NOT_FOUND'])
    expect(code(await wg.call('GET', `/receipts/${second}`))).toEqual([404, 'NOT_FOUND'])
  })

  test('mit einer abgeschlossenen Person ist nur noch Ansehen möglich', async () => {
    const wg = await setUp()
    const entryId = await wg.addExpense()
    const id = await wg.uploaded(entryId)
    await wg.leave('Ben', START)
    expect(code(await wg.upload(entryId, await noise()))).toEqual([409, 'ENTRY_LOCKED'])
    expect(code(await wg.call('DELETE', `/receipts/${id}`))).toEqual([409, 'ENTRY_LOCKED'])
    expect((await wg.call('GET', `/receipts/${id}`)).statusCode).toBe(200)
    expect(await wg.files()).toHaveLength(1)
  })
})

describe('Zusammenspiel mit Buchungen', () => {
  test('nur bestehende Ausgaben nehmen Fotos an', async () => {
    const wg = await setUp()
    const image = await noise()
    expect(code(await wg.upload(await wg.addPayment(), image))).toEqual([409, 'NOT_AN_EXPENSE'])
    expect(code(await wg.upload(randomUUID(), image))).toEqual([404, 'NOT_FOUND'])
    const deleted = await wg.addExpense()
    await wg.call('DELETE', `/entries/${deleted}?version=1`)
    expect(code(await wg.upload(deleted, image))).toEqual([404, 'NOT_FOUND'])
    await expectNothingStored(wg)
  })

  test('die Liste der Buchungen nennt die Fotos in der Reihenfolge des Hochladens', async () => {
    const wg = await setUp()
    const [withPhotos, without] = [await wg.addExpense(), await wg.addExpense()]
    const first = await wg.uploaded(withPhotos)
    t.setNow(new Date(START.getTime() + 1000))
    const second = await wg.uploaded(withPhotos)
    const { entries } = (await wg.call('GET', '/entries')).json()
    const ids = Object.fromEntries(entries.map((e: { id: string; receiptIds: string[] }) => [e.id, e.receiptIds]))
    expect(ids).toEqual({ [withPhotos]: [first, second], [without]: [] })
  })

  test('eine Ausgabe löschen entfernt Dateien und Zeilen, eine abgelehnte Löschung nichts', async () => {
    const wg = await setUp()
    const [entryId, other] = [await wg.addExpense(), await wg.addExpense()]
    await wg.uploaded(entryId)
    await wg.uploaded(entryId)
    const kept = await wg.uploaded(other)
    expect((await wg.call('DELETE', `/entries/${entryId}?version=2`)).statusCode).toBe(409)
    expect(await wg.files()).toHaveLength(3)
    expect((await wg.call('DELETE', `/entries/${entryId}?version=1`)).statusCode).toBe(204)
    const rows = await wg.rows()
    expect(rows.map((row) => row.id)).toEqual([kept])
    expect(await wg.files()).toEqual([`${rows[0]?.fileId}.webp`])
  })

  test('fehlt die Datei, antwortet der Abruf mit 404 und ohne Zwischenspeichern', async () => {
    const wg = await setUp()
    const id = await wg.uploaded(await wg.addExpense())
    await rm(join(uploadDir, wg.householdId), { recursive: true })
    const res = await wg.call('GET', `/receipts/${id}`)
    expect(code(res)).toEqual([404, 'NOT_FOUND'])
    expect(res.headers['cache-control']).toBe('no-store')
    // Deleting still works.
    expect((await wg.call('DELETE', `/receipts/${id}`)).statusCode).toBe(204)
  })

  test('mit der WG verschwinden die Zeilen', async () => {
    const wg = await setUp()
    await wg.uploaded(await wg.addExpense())
    await t.db.delete(households).where(eq(households.id, wg.householdId))
    expect(await wg.rows()).toEqual([])
  })
})

describe('removeOrphanedFiles', () => {
  test('entfernt nur eigene, über eine Stunde alte Dateien ohne Zeile', async () => {
    await removeOrphanedFiles(t) // What earlier tests left behind.
    const wg = await setUp()
    await wg.uploaded(await wg.addExpense())
    const dir = join(uploadDir, wg.householdId)
    const put = async (path: string, minutes: number) => {
      await writeFile(path, 'x')
      const time = new Date(START.getTime() - minutes * 60_000)
      await utimes(path, time, time)
    }
    const age = async (name: string) => {
      const time = new Date(START.getTime() - 61 * 60_000)
      await utimes(join(dir, name), time, time)
    }
    const [used] = await wg.files()
    await age(used!)
    const [oldPhoto, oldUpload, fresh] = [`${randomUUID()}.webp`, `${randomUUID()}.tmp`, `${randomUUID()}.webp`]
    await put(join(dir, oldPhoto), 61)
    await put(join(dir, oldUpload), 61)
    await put(join(dir, fresh), 59)
    await put(join(dir, 'notizen.webp'), 61)
    await put(join(dir, `${randomUUID()}.jpg`), 61)
    await mkdir(join(uploadDir, 'lost+found'), { recursive: true })
    await put(join(uploadDir, 'lost+found', oldPhoto), 61)
    await put(join(uploadDir, oldPhoto), 61)
    // A link to a directory outside is not followed.
    const outside = await mkdtemp(join(tmpdir(), 'outside-'))
    onTestFinished(() => rm(outside, { recursive: true }))
    await put(join(outside, oldPhoto), 61)
    await symlink(outside, join(uploadDir, randomUUID()))

    const before = await wg.files()
    expect(await removeOrphanedFiles(t)).toBe(2)
    expect(new Set(await wg.files())).toEqual(new Set(before.filter((name) => name !== oldPhoto && name !== oldUpload)))
    expect(await readdir(join(uploadDir, 'lost+found'))).toEqual([oldPhoto])
    expect(await readFile(join(uploadDir, oldPhoto), 'utf8')).toBe('x')
    expect(await readdir(outside)).toEqual([oldPhoto])
    expect(await removeOrphanedFiles(t)).toBe(0)
  })

  test('ein Fehler bei einem Ordner oder einer Datei wird gemeldet und hält den Rest nicht auf', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orphans-'))
    const time = new Date(START.getTime() - 61 * 60_000)
    const folder = async () => {
      const dir = join(root, randomUUID())
      await mkdir(dir)
      const path = join(dir, `${randomUUID()}.webp`)
      await writeFile(path, 'x')
      await utimes(path, time, time)
      return dir
    }
    const [unreadable, readOnly, ...fine] = [await folder(), await folder(), await folder(), await folder()]
    await chmod(unreadable!, 0o000)
    await chmod(readOnly!, 0o500)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(async () => {
      log.mockRestore()
      for (const dir of [unreadable!, readOnly!]) await chmod(dir, 0o700)
      await rm(root, { recursive: true })
    })
    expect(await removeOrphanedFiles({ ...t, config: { ...t.config, UPLOAD_DIR: root } })).toBe(2)
    for (const dir of fine) expect(await readdir(dir)).toEqual([])
    expect(await readdir(readOnly!)).toHaveLength(1)
    const reported = log.mock.calls.map((call) => call.join(' '))
    expect(reported).toHaveLength(2)
    for (const dir of [unreadable!, readOnly!]) expect(reported).toContainEqual(expect.stringContaining(dir))
  })

  test('ohne Verzeichnis gibt es nichts zu tun', async () => {
    const config = { ...t.config, UPLOAD_DIR: join(uploadDir, 'fehlt') }
    expect(await removeOrphanedFiles({ ...t, config })).toBe(0)
  })
})
