import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Base path: výchozí './' funguje v kořeni domény i v libovolném podadresáři
// (aplikace používá hash routing). Lze přepsat proměnnou VITE_BASE_PATH, např. "/na-lovu/".
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    base: env.VITE_BASE_PATH || './',
    plugins: [react()],
    build: {
      outDir: 'dist',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
  };
});
