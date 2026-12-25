import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

type Graph = Record<string, string[]>

/** `import … from`, `export … from` and `import '…'` of relative files, but not `import type` and `export type`. Without comments. */
const IMPORT = /^[ \t]*(?:import|export)\b(?![ \t]+type\b)(?:[^'";()=]*?\bfrom\b)?[ \t]*['"](\.[^'"]+)['"]/gm

/** Comments, and the strings in which something may look like one. */
const COMMENT_OR_STRING = /\/\/.*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\[\s\S])*`/g

/** The paths of the relative files that this source loads, as they are written there. */
function importsOf(source: string): string[] {
  const code = source.replace(COMMENT_OR_STRING, (text) => (text.startsWith('/') ? ' ' : text))
  return [...code.matchAll(IMPORT)].map(([, path]) => path!)
}

/** Every TypeScript file below `root` with the files that it loads. */
function importGraph(root: string): Graph {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'))
  return Object.fromEntries(
    files.map((file) => {
      const source = readFileSync(join(root, file), 'utf8')
      const targets = importsOf(source).map((path) => relative(root, join(root, dirname(file), path.replace(/\.js$/, '.ts'))))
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

test.each([
  ["import { a } from './a.js'", ['./a.js']],
  ["import a, * as b from '../a.js'", ['../a.js']],
  ["import './a.js'\nexport * from './b.js'\nexport { c } from \"./c.js\"", ['./a.js', './b.js', './c.js']],
  ["import {\n  a,\n  type B,\n} from './a.js'", ['./a.js']],
  ["import {\n  // Anna's; (old) = new\n  a, /* from 'x' */\n  b,\n} from './a.js'", ['./a.js']],
  ["import {\n  a, // see https://example.com/'\n} from './a.js' // from './b.js'", ['./a.js']],
  ["import type { A } from './a.js'\nexport type { B } from './b.js'", []],
  ["import { a } from 'a'\nimport fs from 'node:fs'", []],
  ["// import './a.js'\n/*\nimport './b.js'\n*/", []],
  ["const pattern = '/*'\nimport './a.js'\nconst end = '*/'", ['./a.js']],
])('the files that a source loads: %j', (source, expected) => {
  expect(importsOf(source)).toEqual(expected)
})

test('a circle of imports is found', () => {
  expect(findCycles({ a: ['b'], b: ['a'] })).toEqual([['a', 'b', 'a']])
})
