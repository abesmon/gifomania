import { gzipSync } from 'node:zlib'

// An original moving circle on a transparent canvas. No external sticker pack needed.
export function tgsFixture(overrides: object = {}) {
  const position = { a: 1, k: [
    { t: 0, s: [160, 256, 0], e: [380, 256, 0], o: { x: [0.33], y: [0] }, i: { x: [0.66], y: [1] } },
    { t: 30, s: [380, 256, 0] },
  ] }
  return gzipSync(JSON.stringify({
    tgs: 1, v: '5.8.1', fr: 30, ip: 0, op: 30, w: 512, h: 512, assets: [],
    layers: [{
      ty: 4, ind: 1, sr: 1, ip: 0, op: 30, st: 0,
      ks: { o: { a: 0, k: 100 }, r: { a: 0, k: 0 }, p: position, a: { a: 0, k: [0, 0, 0] }, s: { a: 0, k: [100, 100, 100] } },
      shapes: [
        { ty: 'el', d: 1, p: { a: 0, k: [0, 0] }, s: { a: 0, k: [210, 210] } },
        { ty: 'fl', c: { a: 0, k: [0.5, 0, 1, 1] }, o: { a: 0, k: 100 }, r: 1 },
      ],
    }],
    ...overrides,
  }))
}
