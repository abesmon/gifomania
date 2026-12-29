#!/usr/bin/env bash
set -euo pipefail

# No override or host port. Use a new project, network and volume for each run.
project="gifomania-check-$(openssl rand -hex 8)"
compose=(docker compose --env-file /dev/null -p "$project" -f docker-compose.yml)
export REGISTRATION_OPEN=false SETUP_CODE='' ENABLE_COMMONS=false PUBLIC_URL='' GIF_SOURCES='[]'

cleanup() {
  "${compose[@]}" down --volumes --rmi local --timeout 10
}
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" up -d --build --wait --wait-timeout 120
"${compose[@]}" exec -T gifomania node --input-type=module <<'NODE'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { stat } from 'node:fs/promises'
const get = async path => {
  const response = await fetch('http://127.0.0.1:3000' + path)
  assert.equal(response.status, 200, path)
  return response
}
assert.notEqual(process.getuid(), 0)
execFileSync('ffmpeg', ['-version'])
assert.equal((await (await get('/healthz')).json()).status, 'ok')
const session = await (await get('/api/v1/session')).json()
assert.equal(session.registrationOpen, false)
assert.equal(session.setupRequired, true)
assert.equal(session.user, null)
assert.ok((await stat('/data/setup-code')).size >= 12)
assert.match(await (await get('/')).text(), /Gifomania/i)
assert.ok((await (await get('/picks/cat.gif')).arrayBuffer()).byteLength > 0)
console.log('Healthy container on', process.arch)
NODE
