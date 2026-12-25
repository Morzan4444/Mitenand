import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

type Graph = Record<string, string[]>

/** `import … from`, `export … from` and `import '…'` of relative files, but not `import type` and `export type`. */
const IMPORT = /^[ \t]*(?:import|export)\b(?![ \t]+type\b)(?:[^'";()=]*?\bfrom\b)?[ \t]*['"](\.[^'"]+)['"]/gm

/** Every TypeScript file below `root` with the files that it loads. */
function importGraph(root: string): Graph {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  return Object.fromEntries(
    files.map((file) => {
      const source = readFileSync(join(root, file), 'utf8')
      const targets = [...source.matchAll(IMPORT)].map(([, path]) =>
        relative(root, join(root, dirname(file), path!.replace(/\.js$/, '.ts'))),
      )
      return [file, targets]
    }),
  )
}

/** The circles that a depth-first search runs into, each as the files along the way. Empty if there is none. */
function findCycles(graph: Graph): string[][] {
  const cycles: string[][] = []
  const done = new Set<string>()
  const path: string[] = []
  const visit = (file: string) => {
    const start = path.indexOf(file)
    if (start >= 0) cycles.push([...path.slice(start), file])
    if (start >= 0 || done.has(file)) return
    path.push(file)
    graph[file]?.forEach(visit)
    path.pop()
    done.add(file)
  }
  Object.keys(graph).forEach(visit)
  return cycles
}

test('no source files import each other in a circle', () => {
  const graph = importGraph(fileURLToPath(new URL('../src', import.meta.url)))
  const targets = Object.values(graph).flat()
  // A path that leads nowhere would hide a circle.
  expect(targets.filter((target) => !(target in graph))).toEqual([])
  expect(targets).not.toHaveLength(0)
  expect(findCycles(graph)).toEqual([])
})

test('a circle of imports is found', () => {
  expect(findCycles({ a: ['b'], b: ['a'] })).toEqual([['a', 'b', 'a']])
})
