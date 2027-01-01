export default {
  entry: ['src/index.ts'],
  format: 'esm',
  splitting: false,
  dts: true,
  clean: true,
  platform: 'node',
  bundle: false,
  treeshake: true,
  target: 'es2022',
  minify: false,
  sourcemap: true,
  tsconfig: './tsconfig.json',
  env: {
    NODE_ENV: process.env.NODE_ENV,
  },
};
