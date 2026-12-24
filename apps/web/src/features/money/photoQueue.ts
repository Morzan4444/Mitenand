import type { QueryClient } from '@tanstack/react-query'
import { ApiError, newId } from '../../api/client'
import { photoKeys } from '../../api/money'
import { preparePhoto, uploadPhoto } from '../../api/photos'
import { onUserChange, refreshed } from '../../api/queries'

export interface Photo {
  /** Also the id of the receipt, so that a repeated upload adds nothing twice. */
  id: string
  name: string
  file: File
  prepared: Promise<Blob>
  status: 'waiting' | 'uploading' | 'done' | 'failed'
  progress: number
  /** Why it failed. */
  code?: string
}

/** The expense that photos belong to. It has to be stored already. */
export interface Target {
  hid: string
  entryId: string
  title: string
}
export type QueuedPhoto = Photo & Target

export function preparePhotos(files: File[]): Photo[] {
  return files.map((file) => {
    const prepared = preparePhoto(file)
    // Whoever waits for it gets the error; until then it is not an unhandled one.
    prepared.catch(() => {})
    return { id: newId(), name: file.name, file, prepared, status: 'waiting', progress: 0 }
  })
}

export const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : 'UNKNOWN')

/** Trying again cannot help with these. */
const FINAL = [
  ...['HEIC', 'UNSUPPORTED_IMAGE', 'PAYLOAD_TOO_LARGE', 'IMAGE_TOO_LARGE'],
  ...['NOT_FOUND', 'ENTRY_LOCKED', 'SERVER_STORAGE_FULL'],
]
export const isFinal = ({ status, code }: Photo) => status === 'failed' && code !== undefined && FINAL.includes(code)

/**
 * Photos on their way to the server. Lives above the pages, so that leaving one loses nothing, and
 * keeps those that failed until somebody tries again or removes them.
 */
class PhotoQueue {
  readonly #queryClient: QueryClient
  readonly #listeners = new Set<() => void>()
  #items: QueuedPhoto[] = []
  #running = false
  #current = new AbortController()

  constructor(queryClient: QueryClient) {
    this.#queryClient = queryClient
    onUserChange(queryClient, () => {
      this.#current.abort()
      this.#set([])
    })
  }

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }
  readonly items = () => this.#items

  /** Whether closing or reloading the window would lose a photo. */
  isOpen = () => this.#items.some(({ status }) => status !== 'done')

  send(target: Target, photos: Photo[]): void {
    this.#set([...this.#items, ...photos.map((photo) => ({ ...photo, ...target }))])
    void this.#run()
  }
  readonly retry = (id: string): void => {
    this.#change(id, { status: 'waiting', progress: 0 })
    void this.#run()
  }
  readonly remove = (id: string): void => this.#set(this.#items.filter((item) => item.id !== id))

  /**
   * One after the other: together they would share the little upstream of a phone and run into the
   * time limit of the server.
   */
  async #run(): Promise<void> {
    if (this.#running) return
    this.#running = true
    let next
    while ((next = this.#items.find(({ status }) => status === 'waiting'))) await this.#upload(next)
    this.#running = false
  }

  async #upload({ id, hid, entryId, prepared }: QueuedPhoto): Promise<void> {
    this.#change(id, { status: 'uploading' })
    try {
      const photo = await prepared
      // Somebody else may have signed in meanwhile.
      if (!this.#items.some((item) => item.id === id)) return
      this.#current = new AbortController()
      const { signal } = this.#current
      const onProgress = (progress: number) => this.#change(id, { progress })
      // As a mutation, so that the rules for all writes hold here too, see createQueryClient.
      const upload = this.#queryClient.getMutationCache().build(this.#queryClient, {
        mutationFn: () => uploadPhoto({ hid, entryId, id, photo, onProgress, signal }),
        meta: { affects: photoKeys(hid) },
        gcTime: 0,
      })
      await upload.execute(undefined)
      this.#change(id, { status: 'done' })
      // From now on it is one of the receipts.
      void refreshed(this.#queryClient, ...photoKeys(hid)).finally(() => this.remove(id))
    } catch (error) {
      this.#change(id, { status: 'failed', code: codeOf(error) })
    }
  }

  #change(id: string, changes: Partial<Photo>): void {
    this.#set(this.#items.map((item) => (item.id === id ? { ...item, ...changes } : item)))
  }
  #set(items: QueuedPhoto[]): void {
    this.#items = items
    const uploading = items.some(({ status }) => status === 'waiting' || status === 'uploading')
    // Adding the same listener again changes nothing.
    if (uploading) window.addEventListener('beforeunload', ask)
    else window.removeEventListener('beforeunload', ask)
    this.#listeners.forEach((listener) => listener())
  }
}

/** Makes the browser ask before it closes the window. */
const ask = (event: Event) => event.preventDefault()

const queues = new WeakMap<QueryClient, PhotoQueue>()

/** The queue of this window. */
export function photoQueue(queryClient: QueryClient): PhotoQueue {
  let queue = queues.get(queryClient)
  if (!queue) queues.set(queryClient, (queue = new PhotoQueue(queryClient)))
  return queue
}
