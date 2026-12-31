// Stand-in for the shell's quick ask bridge, for the quick ask window's page and for
// Settings → Quick ask. Open `/quick-ask.html?shot=<state>`: the page then stands over a
// drawn desktop with one document window, and that window is what a picture shows.
// States: window (default), no-permission, protected, failed, none.
// Control+Alt+Shift+O presses the shortcut again. `window.__manorQuickAsk` keeps the calls.
;(() => {
  const shot = new URLSearchParams(location.search).get('shot') ?? 'window'
  const log = window.__manorQuickAsk = { closed: 0, chats: [], reach: null, permission: 0 }
  const listeners = { open: new Set(), leave: new Set() }
  let granted = shot !== 'no-permission'
  let shown = false
  const rect = () => ({ x: innerWidth / 2 - 330, y: 64, width: 660, height: 470 })

  const paintPage = (context, { x, y, width, height }, scale) => {
    context.fillStyle = '#ffffff'
    context.fillRect(x, y, width, height)
    context.fillStyle = '#e9ebee'
    context.fillRect(x, y, width, 32 * scale)
    ;['#ff5f57', '#febc2e', '#28c840'].forEach((fill, index) => {
      context.fillStyle = fill
      context.beginPath()
      context.arc(x + (18 + index * 18) * scale, y + 16 * scale, 5.5 * scale, 0, 7)
      context.fill()
    })
    context.fillStyle = '#1a1c1f'
    context.font = `500 ${22 * scale}px sans-serif`
    context.fillText('Freelance agreement', x + 60 * scale, y + 90 * scale)
    context.font = `${14 * scale}px sans-serif`
    ;['7. Ending this agreement', 'Either party may end this agreement with one month notice, in writing.', 'The client may end it at once if a deadline slips by more than ten working days.',
      '', '8. Payment', 'Invoices are due within thirty days of receipt.'].forEach((line, index) => context.fillText(line, x + 60 * scale, y + (130 + index * 28) * scale))
  }
  const picture = (kind, area) => {
    const scale = 2
    const from = kind === 'window' ? rect() : area ?? { x: 0, y: 0, width: innerWidth, height: innerHeight }
    const canvas = document.createElement('canvas')
    canvas.width = from.width * scale
    canvas.height = from.height * scale
    const context = canvas.getContext('2d')
    context.fillStyle = '#6f87a8'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const at = rect()
    paintPage(context, { x: (at.x - from.x) * scale, y: (at.y - from.y) * scale, width: at.width * scale, height: at.height * scale }, scale)
    return {
      state: 'picture',
      picture: { dataUrl: canvas.toDataURL('image/jpeg', 0.85), over: kind === 'window' ? { kind, app: 'Preview', title: 'Freelance agreement.pdf' } : { kind } },
      ...(kind === 'window' ? { bounds: at } : {}),
    }
  }
  const take = (kind, area) => {
    if (!granted) return { state: 'no-permission' }
    if (kind === 'window' && shot === 'protected') return { state: 'protected', app: 'Passwords' }
    if (shot === 'failed') return { state: 'failed', message: 'Manor could not take a picture.' }
    if (kind === 'window' && shot === 'none') return { state: 'none' }
    return picture(kind, area)
  }

  let settings = {
    shortcut: 'Alt+Shift+Space',
    taken: null,
    protectedApps: [{ id: 'com.apple.Passwords', name: 'Passwords' }, { id: 'com.apple.keychainaccess', name: 'Keychain Access' }, { id: 'com.1password.1password', name: '1Password' }],
  }
  const change = async (next) => (settings = { ...settings, ...next })
  const opening = () => {
    shown = true
    return { shot: take('window'), botId: localStorage.getItem('stub-quick-ask-bot') }
  }
  const quickAsk = {
    settings: async () => settings,
    // ⌃⌥Space stands in for a shortcut another app holds, ⇧⌘Space for one of macOS.
    setShortcut: (shortcut) => change({ shortcut, taken: shortcut === 'Control+Alt+Space' ? 'app' : shortcut === 'Shift+Command+Space' ? 'macos' : null }),
    addProtectedApp: () => change({ protectedApps: [...settings.protectedApps, { id: 'com.example.bank', name: 'Example Bank' }] }),
    removeProtectedApp: (id) => change({ protectedApps: settings.protectedApps.filter((app) => app.id !== id) }),
    onOpen: (listener) => {
      listeners.open.add(listener)
      queueMicrotask(() => { if (listeners.open.has(listener)) listener(opening()) })
      return () => listeners.open.delete(listener)
    },
    onLeave: (listener) => {
      listeners.leave.add(listener)
      return () => listeners.leave.delete(listener)
    },
    takePicture: async (kind, area) => take(kind, area),
    setReach: (reach) => { log.reach = reach },
    setBot: (botId) => localStorage.setItem('stub-quick-ask-bot', botId),
    openScreenPermission: async () => {
      log.permission += 1
      setTimeout(() => { granted = true }, 4_000)
    },
    closed: () => { log.closed += 1; shown = false },
    showChat: async (chatId) => { log.chats.push(chatId); shown = false },
  }
  window.manorDesktop = { ...window.manorDesktop, quickAsk }

  if (!location.pathname.endsWith('/quick-ask.html')) return
  window.addEventListener('keydown', (event) => {
    if (!event.ctrlKey || !event.altKey || !event.shiftKey || event.code !== 'KeyO') return
    if (shown) listeners.leave.forEach((listener) => listener('shortcut'))
    else listeners.open.forEach((listener) => listener(opening()))
  })
  addEventListener('DOMContentLoaded', () => {
    const desktop = document.createElement('canvas')
    desktop.style.cssText = 'position:fixed;inset:0;z-index:-1'
    document.body.prepend(desktop)
    const draw = () => {
      desktop.width = innerWidth
      desktop.height = innerHeight
      const context = desktop.getContext('2d')
      context.fillStyle = matchMedia('(prefers-color-scheme: dark)').matches ? '#2b3442' : '#a9bdd6'
      context.fillRect(0, 0, innerWidth, innerHeight)
      paintPage(context, rect(), 1)
    }
    draw()
    addEventListener('resize', draw)
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw)
  })
})()
