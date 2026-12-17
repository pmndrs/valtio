import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '..')
const packageJson = readFileSync(join(root, 'package.json'), 'utf8')
const entries = Object.keys(
  (JSON.parse(packageJson) as { exports: object }).exports,
).filter((entry) => entry !== './package.json')

// The package as installed, with the declarations that the build emits for src.
const installed = '/app/node_modules/valtio'
const host: ts.ModuleResolutionHost = {
  fileExists: (file) => {
    if (file === `${installed}/package.json`) {
      return true
    }
    const declaration = file.match(
      /^\/app\/node_modules\/valtio\/dist\/(.+)\.d\.ts$/,
    )
    return (
      !!declaration && existsSync(join(root, 'src', `${declaration[1]}.ts`))
    )
  },
  readFile: (file) =>
    file === `${installed}/package.json` ? packageJson : undefined,
}

describe.each([
  ['node10', ts.ModuleResolutionKind.Node10, ts.ModuleKind.CommonJS],
  ['node16', ts.ModuleResolutionKind.Node16, ts.ModuleKind.Node16],
  ['bundler', ts.ModuleResolutionKind.Bundler, ts.ModuleKind.ESNext],
])('the types with moduleResolution %s', (_, moduleResolution, module) => {
  it.each(entries)('should resolve %s', (entry) => {
    const { resolvedModule } = ts.resolveModuleName(
      `valtio${entry.slice(1)}`,
      '/app/index.ts',
      { module, moduleResolution },
      host,
    )
    expect(resolvedModule?.resolvedFileName).toBe(
      `${installed}/dist/${entry === '.' ? 'index' : entry.slice(2)}.d.ts`,
    )
  })
})

it('should not resolve a deep import with moduleResolution node10', () => {
  const { resolvedModule } = ts.resolveModuleName(
    'valtio/dist/vanilla',
    '/app/index.ts',
    {
      module: ts.ModuleKind.CommonJS,
      moduleResolution: ts.ModuleResolutionKind.Node10,
    },
    host,
  )
  expect(resolvedModule).toBeUndefined()
})
