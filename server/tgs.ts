// Standalone renderer. Only raster pixels cross the process boundary.
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { ImageSurface, parse } from 'lottie.js'

const [input, output] = process.argv.slice(2)
const json = gunzipSync(readFileSync(input!), { maxOutputLength: 2 * 1024 * 1024 })
const doc = JSON.parse(json.toString('utf8'))
if (!Array.isArray(doc?.layers) || !doc.layers.length || doc.layers.length > 512 ||
    (doc.assets ?? []).some((asset: { p?: string; u?: string }) => asset.p || asset.u)) {
  throw new Error('Expected a vector sticker')
}
const anim = parse(doc)
if (anim.width !== 512 || anim.height !== 512 || !(anim.frameRate > 0 && anim.frameRate <= 60) ||
    !(anim.duration > 0 && anim.duration <= 3) || !Number.isFinite(anim.inPoint)) {
  throw new Error('Invalid sticker dimensions or duration')
}
const surface = new ImageSurface(512, 512)
const frames = Math.ceil(anim.duration * 20)
const fd = openSync(output!, 'wx', 0o600)
try {
  for (let i = 0; i < frames; i++) {
    const frame = surface.render(anim, anim.inPoint + anim.totalFrames * i / frames)
    writeFileSync(fd, frame.data)
  }
} finally {
  closeSync(fd)
}
