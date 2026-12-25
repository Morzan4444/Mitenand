import type { Balances, Transfer } from '../../api/money'
import type { Household } from '../../api/queries'
import { formatMoney, t, type TextKey } from '../../i18n/de'

/** Texts that exist twice: "….you" for the person themselves and "….other" with a {name}. */
type PersonalText = {
  [K in TextKey]: K extends `${infer Base}.you` ? (`${Base}.other` extends TextKey ? Base : never) : never
}[TextKey]

export const ownBalance = ({ balances }: Balances, { me }: Household) =>
  balances.find(({ memberId }) => memberId === me.id)?.balance ?? 0

/** Speaks about the members of a household from the view of the person who is signed in. */
export class People {
  readonly #names: Map<string, string>
  readonly #me: string
  readonly currency: string

  constructor(members: { id: string; name: string }[], { currency, me }: Household) {
    this.#names = new Map(members.map(({ id, name }) => [id, name]))
    this.#me = me.id
    this.currency = currency
  }

  isMe = (id: string) => id === this.#me
  name = (id: string) => this.#names.get(id) ?? t('people.unknown')
  money = (cents: number) => formatMoney(cents, this.currency)
  /** "+CHF 5.00" or "−CHF 5.00", for amounts that add up. */
  signed = (cents: number) => `${cents > 0 ? '+' : cents < 0 ? '−' : ''}${this.money(Math.abs(cents))}`

  /** For example "Du hast bezahlt" or "Ben hat bezahlt". */
  say(text: PersonalText, id: string, values: Record<string, string> = {}): string {
    return this.isMe(id) ? t(`${text}.you`, values) : t(`${text}.other`, { name: this.name(id), ...values })
  }

  /** "bekommst CHF 5.00", "schuldet CHF 5.00" or "ausgeglichen": never only a sign or a colour. */
  balance(id: string, cents: number): string {
    if (cents === 0) return t('balance.even')
    return this.say(cents > 0 ? 'balance.gets' : 'balance.owes', id, { amount: this.money(Math.abs(cents)) })
  }

  transfer({ fromId, toId, amount }: Transfer): string {
    const values = { from: this.name(fromId), to: this.name(toId), amount: this.money(amount) }
    if (this.isMe(fromId)) return t('transfer.byMe', values)
    return t(this.isMe(toId) ? 'transfer.toMe' : 'transfer.others', values)
  }

  /** The title of a payment: "Du an Ben". */
  payment(fromId: string, toId: string): string {
    if (this.isMe(fromId)) return t('payment.byMe', { to: this.name(toId) })
    if (this.isMe(toId)) return t('payment.toMe', { from: this.name(fromId) })
    return t('payment.others', { from: this.name(fromId), to: this.name(toId) })
  }
}
