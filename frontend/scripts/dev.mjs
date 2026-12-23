import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const children = new Set()
let stopping = false

function stop(code) {
  if (stopping) return
  stopping = true
  process.exitCode = code
  for (const child of children) child.kill('SIGTERM')
}

function start(command, args) {
  const child = spawn(command, args, {
    // Only Vite should handle terminal shortcuts.
    stdio: [command === 'vite' ? 'inherit' : 'ignore', 'inherit', 'inherit'],
  })
  children.add(child)
  child.on('error', error => {
    console.error(error.message)
    stop(1)
  })
  child.on('exit', code => {
    children.delete(child)
    stop(code ?? 1)
  })
}

process.on('SIGINT', () => stop(0))
process.on('SIGTERM', () => stop(0))

start('wrangler', ['dev', '--config', '../wrangler.jsonc', '--port', '8000'])

// Wait for the Worker before Vite opens a browser that requests /api/auth/config.
const deadline = Date.now() + 30_000
while (!stopping) {
  try {
    const response = await fetch('http://127.0.0.1:8000/api/health', { signal: AbortSignal.timeout(1000) })
    if ((await response.json()).runtime === 'cloudflare') {
      if (!stopping) start('vite', process.argv.slice(2))
      break
    }
  } catch {
    // Wrangler is still compiling or binding its local port.
  }
  if (Date.now() >= deadline) {
    console.error('The local API did not start on port 8000. Check Wrangler output above.')
    stop(1)
  }
  await delay(200)
}
