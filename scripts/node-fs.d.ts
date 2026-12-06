declare const process: { argv: readonly string[] }

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function writeFileSync(path: string, data: string): void
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void
  export function watch(filename: string, listener: () => void): { close(): void }
}
