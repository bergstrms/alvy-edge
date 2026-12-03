// Alvy Edge, mall för Deploy to Cloudflare. Genereras av scripts/build-edge-template.mjs: ändra inte för hand.
// Körs i ert eget Cloudflare-konto och ändrar svaren från er sajt på vägen ut.
// Domänen och adressen till era rättningar fylls i som variabler (ALVY_DOMAIN och ALVY_CONFIG_URL) när ni installerar.
// Hämtar de rättningar ni har godkänt i Alvy och era företagsuppgifter. Ingen besöksdata skickas till Alvy.
// Ta bort routen när ni vill: sajten fungerar som innan. Se https://alvy.se/metod

const ADD_HEADERS = {
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
}

// Från Alvy via ALVY_CONFIG_URL (se mallens start längst ned).
let SECURITY_TXT = null

let LLMS_TXT = null

// AI-sökmotorer som får läsa och citera sajten. Läggs bara till om de inte redan nämns i er robots.txt.
const AI_SEARCH_BOTS = [
  "OAI-SearchBot",
  "ChatGPT-User",
  "PerplexityBot",
  "Perplexity-User",
  "Claude-SearchBot",
  "Claude-User",
  "MistralAI-User",
  "Meta-ExternalFetcher",
  "DuckAssistBot"
]

let ORGANIZATION = null

// https:// och ALVY_DOMAIN.
let SITE = null

// Adressen där Edge hämtar era godkända rättningar (ALVY_CONFIG_URL). null = inga automatiska rättningar.
let CONFIG_URL = null

// Godkända rättningar från ert Alvy-konto. Hämtas med nyckeln ovan, högst varannan minut, och innehåller
// bara sådant som syns på sajten. Ingen besöksdata skickas till Alvy. Svarar Alvy inte visas sajten som
// vanligt, med de fasta rättningarna ovan.
const EDGE_VERSION = '10'
let CACHE = { at: 0, cfg: null, p: null }
// Hur sajtens sida för "finns inte" ser ut. Appar byggda som en enda sida (React, Lovable, v0 m.fl.) svarar 200 med
// samma sida på alla adresser. Då räknas en adress som saknad om svaret är just den sidan. Kontrolleras en gång i timmen.
let FALLBACK = { at: 0, sig: null }
const pageSig = (t) => t.length + ':' + t.slice(0, 4000)
async function fallbackSig(ORIGIN, base, incoming) {
  if (Date.now() - FALLBACK.at < 3600000) return FALLBACK.sig
  FALLBACK.at = Date.now()
  try {
    const r = await ORIGIN(new Request(base + '/sida-' + Math.random().toString(36).slice(2, 10) + '/finns-inte', { headers: { accept: 'text/html', 'user-agent': incoming.headers.get('user-agent') || 'Alvy Edge' } }))
    FALLBACK.sig = r.status === 200 && (r.headers.get('content-type') || '').includes('text/html') ? pageSig(await r.text()) : null
  } catch (e) { FALLBACK.sig = null }
  return FALLBACK.sig
}
async function approved(preview) {
  if (!CONFIG_URL) return null
  // Förhandsvisning från kontot: hämtas varje gång och bara med en tillfällig nyckel.
  if (preview) {
    try { const r = await fetch(CONFIG_URL + '&preview=' + encodeURIComponent(preview.k) + '&mode=' + preview.mode, { signal: AbortSignal.timeout(3000) }); if (r.ok) { const c = await r.json(); if (c && c.v === 1) return c } } catch (e) { /* visa sajten som vanligt */ }
    return null
  }
  if (CACHE.at && Date.now() - CACHE.at < 120000) return CACHE.cfg
  // Bara en hämtning åt gången. Anrop som kommer under tiden väntar på samma svar i stället för att få inga rättningar.
  if (CACHE.p) return CACHE.p
  CACHE.p = (async () => {
    // Senast fungerande konfiguration sparas i Cloudflares cache. Svarar inte Alvy används den, så att till exempel
    // spärren för spårning före samtycke fortsätter fungera.
    const store = typeof caches !== 'undefined' && caches.default ? caches.default : null
    const key = 'https://alvy-edge.invalid/senaste-konfiguration'
    try {
      const r = await fetch(CONFIG_URL, { signal: AbortSignal.timeout(1500), cf: { cacheTtl: 60, cacheEverything: true } })
      if (!r.ok) throw new Error('status ' + r.status)
      const c = await r.json()
      CACHE.cfg = c && c.v === 1 ? c : null
      if (store && CACHE.cfg) await store.put(key, new Response(JSON.stringify(CACHE.cfg), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=604800' } })).catch(() => {})
    } catch (e) {
      if (!CACHE.cfg && store) { try { const hit = await store.match(key); if (hit) CACHE.cfg = await hit.json() } catch (e2) { /* ingen sparad */ } }
    } finally { CACHE.at = Date.now(); CACHE.p = null }
    return CACHE.cfg
  })()
  return CACHE.p
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const bare = (h) => h.replace(/^www\./, '')
const hostIn = (u, hosts) => { try { const h = new URL(u, SITE).hostname; return hosts.some((x) => h === x || h.endsWith('.' + x)) } catch (e) { return false } }

function rewriter(cfg, path, origin, extra) {
  const policy = extra && extra.policy
  const rw = new HTMLRewriter()
  const page = (cfg && cfg.pages && cfg.pages[path]) || {}
  const seen = { org: false, title: false, meta: false, main: false }
  const c = cfg && cfg.consent
  // Sidans språk. Texter som Edge lägger in visas på engelska på sidor med <html lang="en…">.
  const L = { en: false }
  const EN = (cfg && cfg.en) || {}
  const tx = (sv, en) => (L.en && en ? en : sv)
  // Allt som ska sist i <body> samlas här. Cloudflare tillåter bara en onEndTag per element: en ny ersätter den förra.
  const bodyEnd = []
  rw.on('html', { element(e) { L.en = /^en(-|$)/i.test(e.getAttribute('lang') || (cfg && cfg.lang) || '') } })

  if (cfg && cfg.lang) {
    rw.on('html', { element(e) { const l = (e.getAttribute('lang') || '').trim(); if (!l || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(l)) e.setAttribute('lang', cfg.lang) } })
  }
  if (page.title) rw.on('title', { element(e) { seen.title = true; e.setInnerContent(page.title) } })
  if (page.meta) rw.on('meta[name="description"]', { element(e) { seen.meta = true; e.setAttribute('content', page.meta) } })

  // Bilder: alt-text där den saknas, lazy loading långt ned och storlek så att sidan inte hoppar.
  const alt = (cfg && cfg.alt) || {}
  const lazy = new Set((cfg && cfg.lazy) || [])
  const dims = (cfg && cfg.dims) || {}
  if (Object.keys(alt).length || lazy.size || Object.keys(dims).length) {
    rw.on('img', { element(e) {
      let key = null
      try { const u = new URL(e.getAttribute('src') || e.getAttribute('data-src') || '', origin + path); key = bare(u.hostname) === bare(new URL(SITE).hostname) ? u.pathname : u.origin + u.pathname } catch (err) { return }
      const a = e.getAttribute('alt')
      if ((a === null || !a.trim()) && Object.prototype.hasOwnProperty.call(alt, key) && (a === null || alt[key])) e.setAttribute('alt', alt[key])
      if (lazy.has(key) && !e.getAttribute('loading')) { e.setAttribute('loading', 'lazy'); if (!e.getAttribute('decoding')) e.setAttribute('decoding', 'async') }
      const d = dims[key]
      if (d && !e.getAttribute('width') && !e.getAttribute('height')) { e.setAttribute('width', String(d[0])); e.setAttribute('height', String(d[1])); e.setAttribute('data-alvy-dim', '') }
    } })
  }
  // Namn på knappar, länkar och fält, och autofyll i formulär.
  for (const [sel, label, attr, force] of page.names || []) {
    try { rw.on(sel, { element(e) { if (force || !(e.getAttribute(attr) || '').trim()) e.setAttribute(attr, label) } }) } catch (err) { /* selektorn stöds inte här */ }
  }
  // Hoppa till innehållet: länken först i <body>, målet före huvudinnehållet.
  if (cfg && cfg.skip) {
    const target = { element(e) { if (!seen.main) { seen.main = true; e.before('<span id="alvy-main" tabindex="-1"></span>', { html: true }) } } }
    rw.on('main', target).on('[role="main"]', target).on('h1', target)
  }

  // Cookies: Alvy Samtycke läggs först i <head>, och spårning körs först när besökaren har sagt ja.
  if (c && c.remove) {
    const rm = (u) => { try { const x = new URL(u, SITE); return (c.remove.hosts || []).some((h) => x.hostname === h || x.hostname.endsWith('.' + h)) || (c.remove.paths || []).some((pp) => x.pathname.indexOf(pp) === 0) } catch (e) { return false } }
    rw.on('script[src]', { element(e) { if (rm(e.getAttribute('src'))) e.remove() } })
    rw.on('link[href]', { element(e) { if (rm(e.getAttribute('href'))) e.remove() } })
  }
  if (c) {
    rw.on('script[src]', { element(e) {
      const t = (c.trackers || []).find((x) => hostIn(e.getAttribute('src'), x.hosts))
      if (t) { e.setAttribute('type', 'text/plain'); e.setAttribute('data-alvy', t.cat) }
    } })
    let inline = null
    rw.on('script:not([src])', {
      // Vid byte av banner: spårning som den gamla bannern blockerade (type="text/plain") körs via Alvy Samtycke i stället.
      element(e) { const ty = (e.getAttribute('type') || '').toLowerCase(); inline = { buf: '', skip: !!ty && ty !== 'text/javascript' && ty !== 'application/javascript' && !(c.remove && ty === 'text/plain') } },
      text(t) {
        if (!inline || inline.skip) return
        inline.buf += t.text
        if (!t.lastInTextNode) { t.remove(); return }
        const code = inline.buf; inline = null
        const tr = (c.trackers || []).find((x) => x.inline && new RegExp(x.inline).test(code))
        t.replace(tr ? '(window.alvyQ=window.alvyQ||[]).push([' + JSON.stringify(tr.cat) + ',' + JSON.stringify(code).replace(/<\//g, '<\\/').replace(/<!--/g, '<\\!--') + '])' : code, { html: true })
      },
    })
    rw.on('iframe[src]', { element(e) {
      const s = e.getAttribute('src'); const m = (c.embeds || []).find((x) => hostIn(s, x.hosts))
      if (m) { e.setAttribute('data-alvy-src', s); e.setAttribute('data-alvy', m.cat); e.removeAttribute('src') }
    } })
    // Inbäddningar som laddas senare av ett tillägg för lazy loading (data-src) väntar också på samtycke.
    rw.on('iframe[data-src], iframe[data-lazy-src]', { element(e) {
      const a = e.getAttribute('data-src') ? 'data-src' : 'data-lazy-src'; const s = e.getAttribute(a); const m = (c.embeds || []).find((x) => hostIn(s, x.hosts))
      if (m) { e.setAttribute('data-alvy-src', s); e.setAttribute('data-alvy', m.cat); e.removeAttribute(a) }
    } })
  }

  // Början och slutet av <body>: hoppa-länken, företagsuppgifter och cookieinställningar.
  const foot = cfg && cfg.footer
  if (cfg && cfg.skip) rw.on('body', { element(e) { e.prepend('<a class="alvy-skip" href="#alvy-main">' + esc(tx(cfg.skip, EN.skip)) + '</a>', { html: true }) } })
  if (foot || (c && c.link)) {
    bodyEnd.push((end) => {
        let html = ''
        const links = L.en && EN.links ? EN.links : (foot && foot.links) || []
        const line = foot ? tx(foot.line, EN.footerLine) : ''
        if (foot) html += '<div class="alvy-footer" style="margin:24px 16px;text-align:center;font:14px/1.7 system-ui,sans-serif">' + (line ? '<p style="margin:0">' + esc(line) + '</p>' : '') + (links.length ? '<p style="margin:0">' + links.map((l) => '<a href="' + esc(l[1]) + '">' + esc(l[0]) + '</a>').join('<span aria-hidden="true"> | </span>') + '</p>' : '') + '</div>'
        if (c && c.link) html += '<p style="margin:16px;text-align:center;font:14px system-ui,sans-serif"><a href="#cookieinstallningar">' + tx('Cookieinställningar', 'Cookie settings') + '</a></p>'
        if (html) end.before(html, { html: true })
    })
  }

  // Kundens egen policysida: Alvys godkända text i sajtens egen layout. Ersätter bara innehållet i <main> eller
  // <article>, aldrig meny och sidfot. Att lägga till: avsnitten som saknas hamnar sist i texten, eller sist på sidan.
  const pp = cfg && cfg.policyPages && cfg.policyPages[path]
  if (pp && policy) {
    let done = false
    // Texten visas bara på sidor med samma språk som policyn (lang i Alvys HTML): engelska sajter får den engelska versionen.
    const polEn = /^\s*<[^>]*\slang="en"/.test(policy)
    if (pp.sel) rw.on(pp.sel, { element(e) {
      if (done || L.en !== polEn) return
      done = true
      if (pp.mode === 'replace') e.setInnerContent(policy, { html: true })
      else e.append(policy, { html: true })
    } })
    if (pp.mode !== 'replace') bodyEnd.push((end) => { if (!done && L.en === polEn) { done = true; end.before('<div style="max-width:44rem;margin:32px auto;padding:0 20px">' + policy + '</div>', { html: true }) } })
  }

  // Förkryssade rutor för nyhetsbrev och marknadsföring: avmarkeras redan i HTML, och i skriptet nedan för rutor som byggs med JavaScript.
  if (cfg && cfg.optin) {
    const ore = new RegExp(cfg.optin, 'i')
    rw.on('input[type="checkbox"][checked]', { element(e) { if (ore.test([e.getAttribute('name'), e.getAttribute('id'), e.getAttribute('value')].join(' '))) e.removeAttribute('checked') } })
  }
  // Kassa och varukorg: ångerrätt, köpvillkor och ångerfunktionen. Sist i kassaformuläret, annars sist i <main> eller på sidan.
  const co = cfg && cfg.checkout
  if (co && new RegExp(co.re).test(path)) {
    const ce = EN.checkout || {}
    const block = () => '<p class="alvy-checkout" style="margin:16px 0;font-size:.95em">' + esc(tx(co.text, ce.text)) + (co.terms ? ' <a href="' + esc(co.terms) + '">' + tx('Läs våra köpvillkor', ce.terms) + '</a>.' : '') + (co.withdraw ? ' <a href="' + esc(co.withdraw) + '">' + tx('Ångra ett köp', ce.withdraw) + '</a>.' : '') + '</p>'
    let done = false
    const put = (end) => { if (!done) { done = true; end.before(block(), { html: true }) } }
    // Direkt efter kassaformuläret (formuläret kan redan ha en onEndTag för raden om integritet), annars sist i <main> eller på sidan.
    rw.on('form.woocommerce-checkout, form[name="checkout"], form.checkout, form[action*="checkout"], form[action*="/cart"]', { element(e) { if (!done) { done = true; e.after(block(), { html: true }) } } })
    rw.on('main', { element(e) { e.onEndTag(put) } })
    bodyEnd.push(put)
  }
  // Allmänna regler från Alvy: ändra attribut och ta bort element. Nya rättningar av det här slaget kräver ingen ny Edge-kod.
  for (const a of (cfg && cfg.attrs) || []) {
    const sel = a[0], attr = a[1], op = a[2]
    let rx = null
    if (op === 'replace') { try { rx = new RegExp(a[3], 'gi') } catch (e) { continue } }
    try {
      rw.on(sel, { element(e) {
        if (op === 'remove') e.removeAttribute(attr)
        else if (op === 'set') e.setAttribute(attr, a[3])
        else if (rx) { const v = e.getAttribute(attr); if (v != null) { const n = v.replace(rx, a[4] || ''); if (n !== v) e.setAttribute(attr, n) } }
      } })
    } catch (e) { /* selektor som inte stöds */ }
  }
  for (const sel of (cfg && cfg.removeEls) || []) { try { rw.on(sel, { element(e) { e.remove() } }) } catch (e) { /* selektor som inte stöds */ } }
  if (cfg && cfg.canonical) rw.on('link[rel="canonical"]', { element() { seen.canonical = true } })
  // Skript från Alvy sist i <body> (cfg.js): rättvis cookiebanner, förkryssade rutor och rätt org.nr i sidfoten.
  if (cfg && cfg.js) bodyEnd.push((end) => end.before('<script>' + cfg.js + '</script>', { html: true }))

  // Formulär som samlar in e-post eller telefon utan länk till integritetspolicyn får en kort rad sist i formuläret.
  const fp = cfg && cfg.formPrivacy
  if (fp && fp.text && fp.href) {
    let cur = null
    rw.on('form', { element(e) {
      const me = { personal: false, privacy: false }; cur = me
      e.onEndTag((end) => {
        const fe = EN.formPrivacy || {}
        if (me.personal && !me.privacy) end.before('<p class="alvy-privacy" style="margin:8px 0 0;font-size:.9em">' + esc(tx(fp.text, fe.text)) + ' <a href="' + esc(fp.href) + '">' + esc(tx(fp.link || 'Läs mer i vår integritetspolicy', fe.link)) + '</a>.</p>', { html: true })
        if (cur === me) cur = null
      })
    } })
    rw.on('form input', { element(e) { if (cur && (/^(email|tel)$/i.test(e.getAttribute('type') || '') || /mail|phone|telefon/i.test(e.getAttribute('name') || ''))) cur.personal = true } })
    rw.on('form a[href]', { element(e) { if (cur && /integritet|personuppgift|privacy|gdpr|dataskydd/i.test(e.getAttribute('href') || '')) cur.privacy = true } })
  }
  if (cfg && cfg.twitter) rw.on('meta[name="twitter:card"], meta[property="twitter:card"]', { element() { seen.twitter = true } })

  rw.on('script[type="application/ld+json"]', { text(t) { if (/"Organization"|"LocalBusiness"/.test(t.text)) seen.org = true } })
  rw.on('head', { element(e) {
    if (c && c.src) e.prepend('<script src="' + esc(c.src) + '"' + (c.integrity ? ' integrity="' + esc(c.integrity) + '" crossorigin="anonymous"' : '') + (c.policy ? ' data-policy="' + esc(c.policy) + '"' : '') + (c.site ? ' data-site="' + esc(c.site) + '"' : '') + (c.accent ? ' data-accent="' + esc(c.accent) + '"' : '') + (c.title && !L.en ? ' data-title="' + esc(c.title) + '"' : '') + (c.text && !L.en ? ' data-text="' + esc(c.text) + '"' : '') + '></script>', { html: true })
    e.onEndTag((end) => {
      let add = ''
      if (page.title && !seen.title) add += '<title>' + esc(page.title) + '</title>'
      if (page.meta && !seen.meta) add += '<meta name="description" content="' + esc(page.meta) + '">'
      const css = ((cfg && cfg.css) || '') + (page.css || '')
      if (css) add += '<style id="alvy-edge">' + css.replace(/</g, '') + '</style>'
      for (const j of page.jsonld || []) add += '<script type="application/ld+json">' + String(j).replace(/</g, '\\u003c') + '</script>'
      if (ORGANIZATION && !seen.org) add += '<script type="application/ld+json">' + JSON.stringify(ORGANIZATION).replace(/</g, '\\u003c') + '</script>'
      if (cfg && cfg.twitter && !seen.twitter) add += '<meta name="twitter:card" content="summary_large_image">'
      if (cfg && cfg.canonical && !seen.canonical && extra && extra.href) add += '<link rel="canonical" href="' + esc(extra.href) + '">'
      if (add) end.before(add, { html: true })
    })
  } })
  if (bodyEnd.length) rw.on('body', { element(e) { e.onEndTag((end) => { for (const f of bodyEnd) f(end) }) } })
  return rw
}

// Stegvis utrullning: nya rättningar visas först för en del av besökarna. Valet bygger på en hash av IP-adress
// och webbläsare, så att samma besökare ser samma sak. Inget sparas hos besökaren och inget skickas till Alvy.
function staged(cfg, req) {
  const st = cfg && cfg.stage
  if (!st || !st.base || !(Date.now() < Date.parse(st.until))) return { cfg, base: false }
  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-real-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  const s = ip + '|' + (req.headers.get('user-agent') || '')
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0) % 100 < st.pct ? { cfg, base: false } : { cfg: st.base, base: true }
}

const text = (body, status) => new Response(body, { status: status || 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-alvy-edge': EDGE_VERSION } })

async function handle(incoming, originFetch) {
    // Cloudflare skickar env som andra argument. Bara Vercel- och Netlify-adaptrarna skickar en funktion.
    const ORIGIN = typeof originFetch === 'function' ? originFetch : ((r) => fetch(r))
    const url = new URL(incoming.url)
    // Testläge: på Workerns egen adress (…workers.dev) hämtas innehållet från er riktiga sajt.
    const test = url.hostname.endsWith('.workers.dev')
    // Förhandsvisning från Alvy-kontot: ?alvy=forhandsvisning (med ej godkända rättningar) eller ?alvy=av (utan rättningar).
    const mode = url.searchParams.get('alvy'), pk = url.searchParams.get('alvyk')
    const preview = pk && (mode === 'forhandsvisning' || mode === 'av') ? { mode, k: pk } : null
    if (preview) { url.searchParams.delete('alvy'); url.searchParams.delete('alvyk') }
    const request = test ? new Request(SITE + url.pathname + url.search, incoming) : preview ? new Request(url.toString(), incoming) : incoming
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/'
    const pick = preview ? { cfg: preview.mode === 'av' ? null : await approved(preview), base: false } : staged(await approved(null), incoming)
    const cfg = pick.cfg

    // Alltid https och en adress för sajten (301). Inte på Workerns testadress.
    if (cfg && !test && !preview) {
      if (cfg.https && url.protocol === 'http:') return new Response(null, { status: 301, headers: { location: 'https://' + url.host + url.pathname + url.search, 'x-alvy-edge': EDGE_VERSION } })
      if (cfg.host && url.hostname === cfg.host.from) return new Response(null, { status: 301, headers: { location: 'https://' + cfg.host.to + url.pathname + url.search, 'x-alvy-edge': EDGE_VERSION } })
    }
    // Känsliga filer som inte ska gå att läsa (till exempel .git och .env) svarar som om de inte fanns.
    const bl = cfg && cfg.block
    // Adressen jämförs avkodad, med enkla snedstreck och små bokstäver, så att /%2Eenv eller //.env inte slinker igenom.
    let np = path; try { np = decodeURIComponent(path) } catch (e) { /* behåll som den är */ }
    np = np.replace(/\/{2,}/g, '/').toLowerCase()
    const rr = '/wp-json' + ('/' + (url.searchParams.get('rest_route') || '')).replace(/\/{2,}/g, '/').toLowerCase()
    const hit = (p) => (bl.paths || []).some((b) => { b = b.toLowerCase(); return p === b || p.indexOf(b + '/') === 0 || p.indexOf(b + '.') === 0 })
    if (bl && (hit(np) || (url.searchParams.has('rest_route') && hit(rr)) || (bl.author && /^[0-9]+$/.test(url.searchParams.get('author') || '')))) return new Response('Sidan finns inte.\n', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-alvy-edge': EDGE_VERSION } })
    // AI-tjänster som tränar modeller stoppas om ni har valt det. robots.txt är bara en uppmaning.
    const ua = (incoming.headers.get('user-agent') || '').toLowerCase()
    if (cfg && cfg.aibots && cfg.aibots.some((b) => ua.includes(b.toLowerCase()))) return text('AI-träning är inte tillåten på den här webbplatsen.\n', 403)
    // Brutna länkar skickas vidare dit ni har valt.
    if (cfg && cfg.redirects && cfg.redirects[path]) { let loc = cfg.redirects[path]; try { loc = encodeURI(decodeURI(loc)) } catch (e) { loc = encodeURI(loc) } return new Response(null, { status: 301, headers: { location: loc, 'x-alvy-edge': EDGE_VERSION } }) }

    if (SECURITY_TXT && url.pathname === '/.well-known/security.txt') return text(SECURITY_TXT)
    if (LLMS_TXT && url.pathname === '/llms.txt') {
      const own = await ORIGIN(request)
      if (own.ok && !(own.headers.get('content-type') || '').includes('html')) return own
      return text(LLMS_TXT)
    }
    const training = (cfg && cfg.aibots) || []
    if ((AI_SEARCH_BOTS.length || training.length) && url.pathname === '/robots.txt') {
      const own = await ORIGIN(request)
      let body = own.ok && !(own.headers.get('content-type') || '').includes('html') ? await own.text() : 'User-agent: *\nAllow: /\n'
      const has = (b) => new RegExp('user-agent:\\s*' + b + '\\s*$', 'im').test(body)
      const missing = AI_SEARCH_BOTS.filter((b) => !has(b))
      // Spärrar som gäller alla (t.ex. /admin) kopieras in, så att inget öppnas som ni har stängt.
      const star = body.match(/user-agent:\s*\*\s*\n((?:\s*(?:allow|disallow|crawl-delay)\s*:.*\n?)*)/i)
      const keep = star ? star[1].split('\n').map((l) => l.trim()).filter((l) => /^disallow:\s*\/./i.test(l)) : []
      if (missing.length) body = body.trimEnd() + '\n\n# Tillagt av Alvy Edge: AI-sökmotorer får citera sajten\n' + missing.map((b) => ['User-agent: ' + b, ...keep, 'Allow: /'].join('\n')).join('\n\n') + '\n'
      const block = training.filter((b) => !has(b))
      if (block.length) body = body.trimEnd() + '\n\n# Tillagt av Alvy Edge: ingen AI-träning på sajtens innehåll\n' + block.map((b) => 'User-agent: ' + b + '\nDisallow: /').join('\n\n') + '\n'
      return text(body)
    }

    const response = await ORIGIN(request)
    // Ångerfunktionen: formuläret från Alvy visas på er domän, men bara om sajten själv inte har någon sida där.
    // Saknas sidan på sajten? 404/410, eller samma sida som sajten visar för adresser som inte finns.
    const missing = async () => {
      if (response.status === 404 || response.status === 410) return true
      if (response.status !== 200 || !(response.headers.get('content-type') || '').includes('text/html')) return false
      const fb = await fallbackSig(ORIGIN, test ? SITE : url.origin, incoming)
      return !!fb && pageSig(await response.clone().text()) === fb
    }
    if (cfg && cfg.withdraw && path === cfg.withdraw && await missing()) {
      try {
        const p = await fetch(CONFIG_URL.replace('op=edge-config', 'op=edge-withdraw'), { signal: AbortSignal.timeout(3000), cf: { cacheTtl: 600, cacheEverything: true } })
        if (p.ok) return new Response(p.body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=600', 'x-alvy-edge': EDGE_VERSION } })
      } catch (e) { /* visa sajtens egen 404-sida */ }
    }
    // Policys från Alvy visas på er domän, men bara där sajten själv inte har någon sida.
    if (cfg && cfg.policies && cfg.policies[path] && await missing()) {
      try {
        const p = await fetch(CONFIG_URL.replace('op=edge-config', 'op=edge-policy') + '&id=' + encodeURIComponent(cfg.policies[path]), { signal: AbortSignal.timeout(3000), cf: { cacheTtl: 3600, cacheEverything: true } })
        if (p.ok) return new Response(p.body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=600', 'x-alvy-edge': EDGE_VERSION } })
      } catch (e) { /* visa sajtens egen 404-sida */ }
    }

    const out = new Response(response.body, response)
    for (const [name, value] of Object.entries(ADD_HEADERS)) {
      if (!out.headers.has(name)) out.headers.set(name, value) // befintliga headers skrivs aldrig över
    }
    if (cfg && cfg.harden) {
      for (const h of cfg.harden.strip || []) out.headers.delete(h)
      // Cookies får Secure om de saknas, bara över https. SameSite och HttpOnly läggs inte till: SameSite=Lax kan stoppa
      // inloggningen efter kortbetalning (3-D Secure, Klarna), och HttpOnly kan stoppa sajtens egna skript.
      const list = cfg.harden.cookies && out.headers.getSetCookie ? out.headers.getSetCookie() : []
      if (list.length) {
        out.headers.delete('set-cookie')
        for (let ck of list) { if (url.protocol === 'https:' && !/;\s*secure/i.test(ck)) ck += '; Secure'; out.headers.append('set-cookie', ck) }
      }
    }
    // CSP i två steg: först bara rapportering för var tjugonde sidvisning, så att Alvy ser vad sajten laddar.
    // Sedan den policy kunden har godkänt. En befintlig policy från sajten skrivs aldrig över.
    const html = (out.headers.get('content-type') || '').includes('text/html')
    if (cfg && cfg.csp && html && !out.headers.has('content-security-policy')) out.headers.set('content-security-policy', cfg.csp)
    else if (cfg && cfg.cspReport && html && !out.headers.has('content-security-policy') && !out.headers.has('content-security-policy-report-only') && Math.random() < 0.05) out.headers.set('content-security-policy-report-only', "default-src 'self'; report-uri " + CONFIG_URL.replace('op=edge-config', 'op=csp-report'))
    // Efter CSP-raderna ovan, så att else-grenen för rapporteringen inte påverkas.
    // Extra headers från Alvy. En extra Content-Security-Policy med bara upgrade-insecure-requests begränsar inget annat.
    if (cfg && html) for (const h of cfg.addHeaders || []) out.headers.append(h[0], h[1])
    out.headers.set('x-alvy-edge', EDGE_VERSION + (cfg ? '; fixes' : '') + (pick.base ? '; staged' : ''))
    if (preview) { out.headers.set('cache-control', 'no-store'); out.headers.set('x-robots-tag', 'noindex') }
    const type = out.headers.get('content-type') || ''
    if (cfg && cfg.cache && response.ok && !out.headers.has('cache-control') && /^(image\/|font\/|text\/css|text\/javascript|application\/javascript|application\/font)/.test(type)) out.headers.set('cache-control', 'public, max-age=86400')
    if (!type.includes('text/html')) return out
    if (preview && preview.mode === 'av') return out
    if (!cfg && !ORGANIZATION) return out
    // Befintlig policysida som kunden har valt att Alvy ska ersätta eller komplettera.
    let policy = ''
    const pp = cfg && cfg.policyPages && cfg.policyPages[path]
    if (pp && response.status === 200) {
      try {
        const part = pp.mode === 'replace' ? 'all' : (pp.parts || []).join(',')
        const p = await fetch(CONFIG_URL.replace('op=edge-config', 'op=edge-policy') + '&id=' + encodeURIComponent(pp.id) + '&part=' + encodeURIComponent(part), { signal: AbortSignal.timeout(3000), cf: { cacheTtl: 3600, cacheEverything: true } })
        if (p.ok) policy = await p.text()
      } catch (e) { /* sidan visas som den är */ }
    }
    return rewriter(cfg, path, test ? SITE : url.origin, { policy: policy, href: (test ? SITE : url.origin) + url.pathname }).transform(out)
}

const ALVY_EDGE = {
  async fetch(incoming, originFetch) {
    try { return await handle(incoming, originFetch) }
    catch (e) {
      // Ett fel i Alvy får aldrig ta ner sajten: då visas sajten som den är, utan rättningar.
      const ORIGIN = typeof originFetch === 'function' ? originFetch : ((r) => fetch(r))
      if (!incoming.bodyUsed) return ORIGIN(incoming)
      return new Response('Tillfälligt fel. Ladda om sidan.', { status: 502, headers: { 'x-alvy-edge': EDGE_VERSION + '; error' } })
    }
  },
}

// Mallens start: läser Workerns variabler och hämtar företagsuppgifterna från Alvy, sedan körs Edge som vanligt.
let SITE_INFO = { at: 0, ok: false, from: '' }
const cleanDomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '')
async function siteInfo() {
  SITE_INFO.at = Date.now()
  try {
    const r = await fetch(CONFIG_URL + '&site=1', { signal: AbortSignal.timeout(1500), cf: { cacheTtl: 3600, cacheEverything: true } })
    if (!r.ok) return
    const s = await r.json()
    if (!s || s.v !== 1) return
    SECURITY_TXT = typeof s.securityTxt === 'string' ? s.securityTxt : null
    LLMS_TXT = typeof s.llms === 'string' ? s.llms : null
    ORGANIZATION = s.org && typeof s.org === 'object' ? s.org : null
    SITE_INFO.ok = true
  } catch (e) { /* Alvy svarar inte: försök igen om fem minuter, med de uppgifter som redan finns */ }
}
async function setup(env, url, ctx) {
  const domain = cleanDomain(env && env.ALVY_DOMAIN) || (url.hostname.endsWith('.workers.dev') ? '' : url.hostname)
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return new Response('Alvy Edge är inte klar än: fyll i ALVY_DOMAIN (er domän, till exempel exempelbolag.se) under Settings → Variables and Secrets i Workern, och klicka Deploy.\n', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-alvy-edge': EDGE_VERSION } })
  SITE = 'https://' + domain
  const cu = String((env && env.ALVY_CONFIG_URL) || '').trim()
  CONFIG_URL = /^https:\/\/[^\s?#]+\?op=edge-config&k=[a-f0-9]{36}$/.test(cu) ? cu : null
  if (!CONFIG_URL) { SECURITY_TXT = null; LLMS_TXT = null; ORGANIZATION = null; SITE_INFO = { at: 0, ok: false, from: '' }; return null }
  if (SITE_INFO.from !== CONFIG_URL) { SECURITY_TXT = null; LLMS_TXT = null; ORGANIZATION = null; SITE_INFO = { at: 0, ok: false, from: CONFIG_URL } }
  const age = Date.now() - SITE_INFO.at
  // Första gången väntar Edge på uppgifterna. Sedan hämtas de i bakgrunden en gång i timmen (efter fel: var femte minut).
  if (!SITE_INFO.at) await siteInfo()
  else if (age > (SITE_INFO.ok ? 3600000 : 300000)) { const p = siteInfo(); if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p }
  return null
}

export default {
  async fetch(request, env, ctx) {
    const stop = await setup(env, new URL(request.url), ctx)
    return stop || ALVY_EDGE.fetch(request, env)
  },
}
