import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Synthetic test patterns only. Use a normal, seekable MP4 with the moov atom at the end.
export function videoFixture(dir: string, seconds = 1, size = '160x90', source = 'testsrc2') {
  const path = join(dir, 'clip.mp4')
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', source + '=size=' + size + ':rate=24',
    '-t', String(seconds), '-threads', '2', '-c:v', 'mpeg4', '-q:v', '5', '-an', '-y', path,
  ])
  return readFileSync(path)
}
