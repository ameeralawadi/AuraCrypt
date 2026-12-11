import { defineConfig } from 'vite'
import fs from 'node:fs'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  root: fs.realpathSync(process.cwd()),
  base:'./',
  plugins: [react()],
  css: {
    preprocessorOptions: {
      less: {
        math: "always",
        relativeUrls: true,
        javascriptEnabled: true
      },
    },
  },
  build: {
    assetsInlineLimit: 100000,
  },
})
