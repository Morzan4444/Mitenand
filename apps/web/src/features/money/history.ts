import type { EntryContent } from '../../api/money'
import { formatDay, t } from '../../i18n/de'
import type { People } from './people'

/** What a change was about, one sentence for each difference. */
export function describeChange(before: EntryContent, after: EntryContent, people: People): string[] {
  const { money, name } = people
  const texts: string[] = []
  const replaced = (what: string, now: string, old: string) => {
    if (now !== old) texts.push(t('history.replaced', { what, now, before: old }))
  }
  const quoted = (text: string) => (text === '' ? t('history.nothing') : `«${text}»`)

  replaced(t('history.amount'), money(after.amount), money(before.amount))
  replaced(t('history.description'), quoted(after.description), quoted(before.description))
  replaced(t('history.date'), formatDay(after.date), formatDay(before.date))
  replaced(t('history.payer'), name(after.payerId), name(before.payerId))
  if (after.toId && before.toId) replaced(t('history.recipient'), name(after.toId), name(before.toId))
  if (after.split && before.split && after.split.mode !== before.split.mode) {
    replaced(t('split.title'), t(`split.${after.split.mode}`), t(`split.${before.split.mode}`))
  }

  const weights = (content: EntryContent) =>
    content.split?.mode === 'weights' && content.split.weights.map((w) => `${name(w.memberId)} ${w.weight}`).join(', ')
  const [now, old] = [weights(after), weights(before)]
  // The amounts can stay the same.
  if (now && old) replaced(t('split.weightsLegend'), now, old)

  const shareBefore = new Map(before.shares.map((share) => [share.memberId, share.amount]))
  const shareAfter = new Map(after.shares.map((share) => [share.memberId, share.amount]))
  for (const id of new Set([...shareBefore.keys(), ...shareAfter.keys()])) {
    const old = shareBefore.get(id)
    const now = shareAfter.get(id)
    if (now === undefined) texts.push(people.say('history.left', id, { amount: money(old!) }))
    else if (old === undefined) texts.push(people.say('history.added', id, { amount: money(now) }))
    else replaced(t('history.share', { name: name(id) }), money(now), money(old))
  }
  return texts
}
