import type { UserConfig } from 'tsdown'
import { defineConfig } from 'tsdown'

const config: UserConfig = defineConfig({
  // `rolldown.config.ts` builds the module.
  entry: { index: 'src/types.ts' },
  format: 'esm',
  clean: false,
  dts: { dtsOnly: true },
  deps: { alwaysBundle: [/^pdfjs-dist/], onlyBundle: [/^pdfjs-dist/] },
})

export default config
