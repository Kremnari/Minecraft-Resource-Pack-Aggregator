import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import aurelia from '@aurelia/vite-plugin';
import babel from 'vite-plugin-babel';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: '/desktop/',
  server: {
    open: !process.env.CI,
    port: 9000,
    host: true,
    allowedHosts: ['internal.digitalpsigen.com'],
  },
  esbuild: {
    target: 'es2022'
  },
  plugins: [
    aurelia({
      useDev: true,
    }),
    babel(),
    tailwindcss(),
    nodePolyfills(),
  ],
});
