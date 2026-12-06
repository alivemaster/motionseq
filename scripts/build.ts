import * as esbuild from 'esbuild'
import { mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs'

const watchMode = process.argv.includes('--watch')
const figDir = 'node_modules/@rogieking/figui3/dist'
const markers = {
  css: '<!--FIGCSS-->',
  fig: '<!--FIGJS-->',
  script: '<!--SCRIPT-->',
} as const

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function inline(tag: 'style' | 'script', source: string): string {
  const closer = new RegExp(`</${tag}`, 'gi')
  return `<${tag}>\n${source.replace(closer, `<\\/${tag}`)}\n</${tag}>`
}

function writeUi(js: string): void {
  let html = readFileSync('src/ui.html', 'utf8')
  for (const marker of Object.values(markers)) {
    if (!html.includes(marker)) throw new Error(`src/ui.html is missing ${marker}`)
  }
  const pieces = {
    [markers.css]: inline('style', readFileSync(`${figDir}/fig.css`, 'utf8')),
    [markers.fig]: inline('script', readFileSync(`${figDir}/fig.js`, 'utf8')),
    [markers.script]: inline('script', js),
  }
  html = html.replace(
    new RegExp(Object.keys(pieces).map(escapeRegExp).join('|'), 'g'),
    (marker) => pieces[marker as keyof typeof pieces],
  )
  mkdirSync('dist', { recursive: true })
  writeFileSync('dist/ui.html', html)
}

const uiPlugin: esbuild.Plugin = {
  name: 'inline-ui',
  setup(build) {
    build.onEnd((result) => {
      const file = result.outputFiles?.[0]
      if (result.errors.length > 0 || !file) return
      writeUi(file.text)
    })
  },
}

const sandboxOptions: esbuild.BuildOptions = {
  entryPoints: ['src/index.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/index.js',
  logLevel: 'info',
}

const uiOptions: esbuild.BuildOptions = {
  entryPoints: ['src/ui.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  write: false,
  plugins: [uiPlugin],
  logLevel: 'info',
}

if (watchMode) {
  const sandbox = await esbuild.context(sandboxOptions)
  const ui = await esbuild.context(uiOptions)
  await sandbox.watch()
  await ui.watch()
  watch('src/ui.html', () => {
    void ui.rebuild()
  })
} else {
  await esbuild.build(sandboxOptions)
  await esbuild.build(uiOptions)
}
