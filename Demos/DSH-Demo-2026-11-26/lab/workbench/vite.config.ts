import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  base: '/workbench/',
  plugins: [vue()],
  server: { proxy: { '/api': 'http://127.0.0.1:17000', '/login': 'http://127.0.0.1:17000',
    '/agent': 'http://127.0.0.1:17000', '/dsh': { target: 'http://127.0.0.1:17000', ws: true } } },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
})
