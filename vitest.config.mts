import { resolve } from 'path'
import { transformAsync } from '@babel/core'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    {
      // Compiles a module that is imported as compiler:<module> with React Compiler.
      name: 'react-compiler',
      enforce: 'pre',
      async resolveId(source, importer) {
        if (source.startsWith('compiler:')) {
          const resolved = await this.resolve(
            source.slice('compiler:'.length),
            importer,
          )
          return resolved && `${resolved.id}?compiler`
        }
      },
      async transform(code, id) {
        if (id.endsWith('?compiler')) {
          const result = await transformAsync(code, {
            filename: id.slice(0, -'?compiler'.length),
            babelrc: false,
            configFile: false,
            parserOpts: { plugins: ['typescript'] },
            plugins: [
              ['babel-plugin-react-compiler', { panicThreshold: 'all_errors' }],
            ],
            sourceMaps: true,
          })
          return { code: result.code, map: result.map }
        }
      },
    },
  ],
  resolve: {
    alias: [
      { find: /^valtio$/, replacement: resolve('./src/index.ts') },
      { find: /^valtio(.*)$/, replacement: resolve('./src/$1.ts') },
    ],
  },
  test: {
    name: 'valtio',
    // Keeping globals to true triggers React Testing Library's auto cleanup
    // https://vitest.dev/guide/migration.html
    globals: true,
    setupFiles: ['tests/setup.ts'],
    coverage: {
      include: ['src/**/'],
      reporter: ['text', 'json', 'html', 'text-summary'],
      reportsDirectory: './coverage/',
      provider: 'v8',
    },
    environment: 'jsdom',
    dir: 'tests',
    reporters: process.env.GITHUB_ACTIONS
      ? ['default', 'github-actions']
      : ['default'],
  },
})
