import type { ItemChanges, ListItem, Operation } from './overlay'

// What this device keeps for using the shopping list without a connection, in localStorage:
//   lists:<userId>:me                 nothing but the fact that this person is signed in here
//   lists:<userId>:households         id and name of the households in which the person lives
//   lists:<userId>:items:<hid>        the shopping list as last seen
//   lists:<userId>:op:<hid>:<opId>    one change that the server has not confirmed
//   lists:sender                      which window is sending, see sender.ts
// Every change has a key of its own, so that two windows never overwrite each other's.
const PREFIX = 'lists:'
export const SENDER_KEY = `${PREFIX}sender`
/** How many ids belong into the keys of each kind. */
const PARTS: Record<string, number | undefined> = { me: 1, households: 1, items: 2, op: 3 }
/** To be raised whenever the stored form changes. Whatever is from another version is removed. */
const VERSION = 1

/** A change of the household `hid`. With `failed`, the reason why the server never gets it. */
export type QueuedOperation = Operation & { hid: string; failed?: string }
export type KnownHousehold = { id: string; name: string }

interface StoredKey {
  key: string
  user: string
  kind: string
  hid: string | undefined
  opId: string | undefined
}

/** localStorage. What does not fit there, or if it is blocked, is kept in the memory of this window. */
class Storage {
  readonly #memory = new Map<string, string>()

  /** All keys of the lists. */
  keys(): string[] {
    const keys = attempt(() => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '')) ?? []
    return [...new Set([...keys, ...this.#memory.keys()])].filter((key) => key.startsWith(PREFIX))
  }
  /** Whatever is not as expected is removed. */
  read<T>(key: string, isValid: (value: unknown) => value is T): T | undefined {
    const text = this.#memory.get(key) ?? attempt(() => localStorage.getItem(key))
    if (text == null) return undefined
    const stored = attempt(() => JSON.parse(text) as unknown)
    if (isObject(stored) && stored.v === VERSION && isValid(stored.data)) return stored.data
    this.remove(key)
    return undefined
  }
  write(key: string, data: unknown): void {
    const text = JSON.stringify({ v: VERSION, data })
    try {
      localStorage.setItem(key, text)
      this.#memory.delete(key)
    } catch {
      this.#memory.set(key, text)
    }
  }
  remove(key: string): void {
    this.#memory.delete(key)
    attempt(() => localStorage.removeItem(key))
  }
  isOnlyInMemory = (key: string) => this.#memory.has(key)
  /** Leaves what is in localStorage, for example because another window has written something newer. */
  forgetMemory = (key: string) => void this.#memory.delete(key)
}

export class DeviceStore {
  readonly #storage = new Storage()
  readonly #listeners = new Set<() => void>()
  #user: string | undefined
  #version = 0
  #operations: QueuedOperation[] | undefined

  constructor(onItemsFromOtherWindow: (hid: string) => void) {
    window.addEventListener('storage', ({ key }) => {
      if (key !== null && !key.startsWith(PREFIX)) return
      if (key !== null) this.#storage.forgetMemory(key)
      const [, user, kind, hid] = key?.split(':') ?? []
      if (kind === 'items' && hid && user === this.#user) onItemsFromOtherWindow(hid)
      this.changed()
    })
  }

  /** The person whose data is used; undefined while nobody is signed in or it is not known who. */
  get user() {
    return this.#user
  }
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => void this.#listeners.delete(listener)
  }
  /** Another one after every change. */
  readonly version = () => this.#version
  changed(): void {
    this.#operations = undefined
    this.#version++
    this.#listeners.forEach((listener) => listener())
  }

  /** The person who was signed in when this device last heard from the server. */
  lastUser(): string | undefined {
    const users = this.#keys().filter(({ key, kind }) => kind === 'me' && this.#storage.read(key, isObject)).map(({ user }) => user)
    return users.length === 1 ? users[0] : undefined
  }
  /** Without an answer of the server: the last person stands in. */
  assume(user: string): void {
    this.#user = user
    this.changed()
  }
  /** The server says who is signed in. Nothing of anybody else stays. */
  enter(user: string): void {
    this.#remove((key) => key.user !== user)
    this.#storage.write(keyOf(user, 'me'), {})
    this.#user = user
    this.changed()
  }
  /**
   * The session is over or belongs to somebody else. Unconfirmed changes wait for the same person;
   * the lists would otherwise open for anybody who picks up the device. If somebody else has signed
   * in through another window, what that one has stored since stays.
   */
  leave({ nobodyIsSignedIn = false, byOtherWindow = false } = {}): void {
    if (byOtherWindow) {
      // What is stored may already be from the next person, or from the same one signed in again.
      this.#keys().forEach(({ key, kind }) => kind !== 'op' && this.#storage.forgetMemory(key))
      this.#user = undefined
      return this.changed()
    }
    this.#remove(({ user, kind }) => kind !== 'op' && (nobodyIsSignedIn || user === this.#user))
    this.#user = undefined
    this.changed()
  }
  /** Somebody has signed out in another window, which has removed everything there was at that time. */
  signedOut(user: string, at: number): void {
    this.#keys()
      .filter((key) => key.user === user)
      .forEach(({ key, kind }) => {
        if (kind !== 'op') return this.#storage.forgetMemory(key)
        const operation = this.#storage.read(key, isOperation)
        // Later ones are from the same person signed in again.
        if (operation && operation.at <= at) this.#storage.remove(key)
      })
    this.changed()
  }
  /** Removes everything of everybody. */
  clear(): void {
    this.#storage.keys().forEach((key) => this.#storage.remove(key))
    this.#user = undefined
    this.changed()
  }

  households = () => this.#read('households', isListOf(isHousehold))
  setHouseholds = (households: KnownHousehold[]) =>
    this.#write('households', households.map(({ id, name }) => ({ id, name })))
  /** All households of which something is stored, no matter for whom. */
  householdIds(): Set<string> {
    const lists = this.#keys().filter(({ kind }) => kind === 'households')
    const households = lists.flatMap(({ key }) => this.#storage.read(key, isListOf(isHousehold)) ?? [])
    return new Set([...households.map(({ id }) => id), ...this.#keys().flatMap(({ hid }) => hid ?? [])])
  }
  dropHousehold(hid: string): void {
    this.#remove((key) => key.user === this.#user && key.hid === hid)
    const others = this.households()?.filter(({ id }) => id !== hid)
    if (others) this.setHouseholds(others)
    this.changed()
  }

  items = (hid: string) => this.#read(`items:${hid}`, isListOf(isItem))
  setItems = (hid: string, items: ListItem[]) =>
    this.#write(
      `items:${hid}`,
      items.map(({ id, name, quantity, createdAt, checkedAt }) => ({ id, name, quantity, createdAt, checkedAt })),
    )

  /** All changes of the person that are kept, in the order in which they were made. */
  operations(): QueuedOperation[] {
    return (this.#operations ??= this.#keys()
      .flatMap(({ key, user, kind, hid, opId }): QueuedOperation[] => {
        if (user !== this.#user || kind !== 'op' || !hid) return []
        const operation = this.#storage.read(key, isOperation)
        if (!operation) return []
        if (operation.opId === opId) return [{ ...operation, hid }]
        this.#storage.remove(key)
        return []
      })
      .sort((a, b) => a.at - b.at || (a.opId < b.opId ? -1 : 1)))
  }
  /** For when another window may have changed something of which this one has not heard yet. */
  readAgain(): void {
    this.#operations = undefined
  }
  put({ hid, ...operation }: QueuedOperation): void {
    if (this.#user === undefined) return
    this.#storage.write(keyOf(this.#user, `op:${hid}:${operation.opId}`), operation)
    this.changed()
  }
  drop(...operations: QueuedOperation[]): void {
    if (this.#user === undefined || operations.length === 0) return
    operations.forEach(({ hid, opId }) => this.#storage.remove(keyOf(this.#user!, `op:${hid}:${opId}`)))
    this.changed()
  }
  /** Whether a change would be lost if this window were closed or loaded again. */
  hasUnsaved = () => this.#keys().some(({ key, kind }) => kind === 'op' && this.#storage.isOnlyInMemory(key))

  /** Removes those that this app would not write. */
  #keys(): StoredKey[] {
    return this.#storage.keys().flatMap((key) => {
      if (key === SENDER_KEY) return []
      const [, user = '', kind = '', hid, opId, ...rest] = key.split(':')
      const parts = [user, hid, opId].filter((part) => part !== undefined)
      if (PARTS[kind] === parts.length && parts.every(Boolean) && rest.length === 0) return [{ key, user, kind, hid, opId }]
      this.#storage.remove(key)
      return []
    })
  }
  #remove(condition: (key: StoredKey) => boolean): void {
    this.#keys().filter(condition).forEach(({ key }) => this.#storage.remove(key))
  }
  #read<T>(name: string, isValid: (value: unknown) => value is T): T | undefined {
    return this.#user === undefined ? undefined : this.#storage.read(keyOf(this.#user, name), isValid)
  }
  /** Not after signing out in another window, of which this one has not heard yet. */
  #write(name: string, data: unknown): void {
    if (this.#user === undefined || !this.#storage.read(keyOf(this.#user, 'me'), isObject)) return
    this.#storage.write(keyOf(this.#user, name), data)
  }
}

const keyOf = (user: string, name: string) => `${PREFIX}${user}:${name}`

/** localStorage throws if it is blocked. */
function attempt<T>(action: () => T): T | undefined {
  try {
    return action()
  } catch {
    return undefined
  }
}

// Whatever is stored may have been changed by anything, so nothing is taken for granted.

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isString = (value: unknown) => typeof value === 'string'
const isText = (value: unknown) => value === null || isString(value)
const isTime = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const isMissingOr = (isValid: (value: unknown) => boolean, value: unknown) => value === undefined || isValid(value)
const isBoolean = (value: unknown) => typeof value === 'boolean'
const isListOf =
  <T>(isValid: (value: unknown) => value is T) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every(isValid)

const isHousehold = (value: unknown): value is KnownHousehold =>
  isObject(value) && isString(value.id) && isString(value.name)
const isItem = (value: unknown): value is ListItem =>
  isObject(value) &&
  isString(value.id) &&
  isString(value.name) &&
  isText(value.quantity) &&
  isTime(value.createdAt) &&
  (value.checkedAt === null || isTime(value.checkedAt))
const isChanges = (value: unknown): value is ItemChanges =>
  isObject(value) &&
  isMissingOr(isString, value.name) &&
  isMissingOr(isText, value.quantity) &&
  isMissingOr(isBoolean, value.checked)
/** The latest moment that a Date can hold. */
const MAX_TIME = 8.64e15

function isOperation(value: unknown): value is Operation & { failed?: string } {
  if (!isObject(value) || !isString(value.opId) || !isMissingOr(isString, value.failed)) return false
  if (typeof value.at !== 'number' || !(Math.abs(value.at) <= MAX_TIME)) return false
  switch (value.kind) {
    case 'add':
      return isString(value.id) && isString(value.name) && isText(value.quantity) && isMissingOr(isBoolean, value.checked)
    case 'change':
      return isString(value.id) && isChanges(value.changes)
    case 'remove':
      return Array.isArray(value.ids) && value.ids.every(isString)
    default:
      return false
  }
}
