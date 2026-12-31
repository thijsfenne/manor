// Simulated readings for the rail's resource meter, because a spike cannot fill the Mac's
// memory. Load it with
// `MANOR_VERIFY_INIT_SCRIPT=$PWD/.cursor/skills/verify-manor/stubs/machine-load.js` on
// `launch`. Control+Alt+Shift+1 to 4 pick normal, warning, memory high and CPU high;
// Control+Alt+Shift+0 goes back to the server's own readings. Only the page sees them.
(() => {
  const GIB = 2 ** 30
  const reading = (memory, cpu) => ({
    memory: { used: Math.round(16 * GIB * memory / 100), total: 16 * GIB, percent: memory },
    cpu,
    disk: { used: 812e9, total: 994e9, percent: 82 },
    high: Math.max(memory, cpu) >= 90,
  })
  const READINGS = { Digit1: reading(58, 21), Digit2: reading(79, 82), Digit3: reading(93, 78), Digit4: reading(64, 96) }

  let simulated = null
  let last = null
  const sockets = new Set()

  const Real = window.WebSocket
  window.WebSocket = class extends Real {
    constructor(...args) {
      super(...args)
      sockets.add(this)
      this.addEventListener('close', () => sockets.delete(this))
      // Registered before the app's own listener, so a real reading never undoes a simulated one.
      this.addEventListener('message', (event) => {
        if (event.manorFixture || typeof event.data !== 'string' || !event.data.startsWith('{"type":"machine_load"')) return
        last = JSON.parse(event.data).load
        if (simulated !== null) event.stopImmediatePropagation()
      })
    }
  }

  window.addEventListener('keydown', (event) => {
    if (!(event.ctrlKey && event.altKey && event.shiftKey)) return
    if (event.code !== 'Digit0' && !(event.code in READINGS)) return
    event.preventDefault()
    simulated = READINGS[event.code] ?? null
    const load = simulated ?? last
    if (load === null) return
    for (const socket of sockets) {
      const message = new MessageEvent('message', { data: JSON.stringify({ type: 'machine_load', load }) })
      message.manorFixture = true
      socket.dispatchEvent(message)
    }
  }, true)
})()
