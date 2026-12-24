const paths = {
  home: 'M4 11 12 4l8 7M6 9.5V20h12V9.5M10 20v-6h4v6',
  money: 'M4 7h16v11H4zM4 11h16M15 15h2',
  household: 'M8.5 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5M16 11.5a2.5 2.5 0 1 0-1.2-4.7M17 14.2c2.4.4 4 2.2 4 4.8',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c0-3.6 3.3-6 7.5-6s7.5 2.4 7.5 6',
  back: 'M14 6l-6 6 6 6',
  switch: 'M8 10l4-4 4 4M8 14l4 4 4-4',
}

export type IconName = keyof typeof paths

/** Decoration next to a text; hidden from screen readers. */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
