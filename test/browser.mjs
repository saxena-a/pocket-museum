// Runs the component in a real Chrome. Set CHROME to its path if it isn't in the usual place.
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const root = new URL('..', import.meta.url)
const types = { js: 'text/javascript', html: 'text/html', webp: 'image/webp' }
const server = createServer(async (q, r) => {
  const path = new URL(q.url, 'http://x').pathname.slice(1)
  if (path === 'blank') return r.setHeader('content-type', 'text/html').end('<!doctype html><script type="module" src="pocket-museum.js"></script><style>body{margin:0}</style>')
  if (path === 'favicon.ico') return r.writeHead(204).end()
  try { const body = await readFile(new URL(path || 'index.html', root)); r.setHeader('content-type', types[(path || 'index.html').split('.').pop()] ?? 'text/plain').end(body) } catch { r.writeHead(404).end() }
}).listen(0)
await new Promise(done => server.on('listening', done))
const at = `http://localhost:${server.address().port}/`

const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])]
})

// A page with n plain coloured pictures on it, 320 by 240 so that software rendering keeps up
async function open(n, { attributes = '', wrap = false, expectWarning = false, ...options } = {}) {
  const page = await browser.newPage({ viewport: { width: 320, height: 240 }, ...options })
  page.problems = []
  page.on('pageerror', e => page.problems.push(e.message))
  page.on('console', m => { if (['error', 'warning'].includes(m.type()) && !/GPU stall|GL Driver/.test(m.text())) page.problems.push(m.text()) })
  await page.goto(at + 'blank')
  await page.evaluate(([n, attributes, wrap]) => {
    window.said = []
    const svg = i => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${i % 3 ? 90 : 60}" height="60"><rect width="100%" height="100%" fill="hsl(${i * 40} 90% 45%)"/></svg>`)
    const img = i => `<img alt="Picture ${i}" src="${svg(i)}">`
    document.body.innerHTML = `<pocket-museum style="height:240px" ${attributes}>${Array.from({ length: n }, (_, i) => (wrap ? `<a href="#p${i}">${img(i)}</a>` : img(i))).join('')}</pocket-museum><div style="height:2000px"></div>`
    window.m = document.querySelector('pocket-museum')
    for (const t of ['look', 'open']) m.addEventListener(t, e => said.push([t, e.detail.index]))
  }, [n, attributes, wrap])
  page.done = async () => { if (!expectWarning) assert.deepEqual(page.problems, []); await page.close() }
  return page
}
const slider = p => p.evaluate(() => m.shadowRoot.querySelector('canvas').getAttribute('aria-valuetext'))
const until = (p, f, arg) => p.waitForFunction(f, arg, { timeout: 25000 })
const arrived = (p, i) => until(p, i => said.at(-1)?.[0] === 'look' && said.at(-1)[1] === i, i)

const tests = {
  async 'starts on the floor, then walks'() {
    const p = await open(30)
    await until(p, () => said.length)
    assert.equal(await slider(p), 'All 30, seen from the floor')
    await p.evaluate(() => m.go(3)); await arrived(p, 3)
    assert.equal(await slider(p), 'Picture 3, 4 of 30')
    await p.evaluate(() => m.up()); await arrived(p, -1)
    await p.done()
  },
  async 'keyboard'() {
    const p = await open(30)
    await until(p, () => said.length)
    await p.keyboard.press('Tab'); await p.keyboard.press('ArrowRight'); await arrived(p, 0)
    await p.keyboard.press('ArrowRight'); await arrived(p, 1)
    await p.keyboard.press('End'); await arrived(p, 29)
    await p.keyboard.press('Enter')
    assert.deepEqual(await p.evaluate(() => said.at(-1)), ['open', 29])
    await p.keyboard.press('Escape'); await arrived(p, -1)
    await p.done()
  },
  async 'click opens the picture you face, and follows its link'() {
    const p = await open(30, { wrap: true })
    await until(p, () => said.length)
    await p.evaluate(() => m.go(5)); await arrived(p, 5); await p.waitForTimeout(2500)
    await p.mouse.click(160, 118)
    assert.deepEqual(await p.evaluate(() => said.at(-1)), ['open', 5])
    assert.equal(await p.evaluate(() => location.hash), '#p5')
    await p.evaluate(() => { location.hash = ''; m.addEventListener('open', e => e.preventDefault()) })
    await p.mouse.click(160, 118)
    assert.equal(await p.evaluate(() => location.hash), '')
    await p.done()
  },
  async 'drag walks forward'() {
    const p = await open(30)
    await until(p, () => said.length)
    await p.evaluate(() => m.go(5)); await arrived(p, 5); await p.waitForTimeout(2500)
    await p.mouse.move(280, 118); await p.mouse.down(); await p.mouse.move(150, 118, { steps: 6 }); await p.mouse.move(20, 118, { steps: 6 }); await p.waitForTimeout(200); await p.mouse.up()
    assert.ok(await p.evaluate(() => m.index) > 5)
    assert.ok(!(await p.evaluate(() => said.some(s => s[0] === 'open'))))
    await p.done()
  },
  async 'the page scrolls, unless wheel is set, and again at the end'() {
    const p = await open(12)
    await until(p, () => said.length)
    await p.mouse.move(160, 100); await p.mouse.wheel(0, 90)
    await until(p, () => scrollY > 0)
    await p.evaluate(() => { scrollTo(0, 0); m.setAttribute('wheel', '') })
    await p.mouse.wheel(0, 90); await arrived(p, 0)
    assert.equal(await p.evaluate(() => scrollY), 0)
    for (let i = 0; i < 5; i++) { await p.mouse.wheel(0, 270); await p.waitForTimeout(60) }
    await until(p, () => scrollY > 0)
    assert.equal(await p.evaluate(() => m.index), 11)
    await p.done()
  },
  async 'rehangs, and refuses a bad list'() {
    const p = await open(30)
    await until(p, () => said.length)
    assert.equal(await p.evaluate(() => { m.hang((a, b) => b.alt.localeCompare(a.alt, 'en', { numeric: true })); return m.images[0].alt }), 'Picture 29')
    assert.ok(await p.evaluate(() => { try { m.hang(m.images.slice(1)) } catch (e) { return e instanceof TypeError } }))
    await p.evaluate(() => m.go(0)); await until(p, () => m.shadowRoot.querySelector('canvas').getAttribute('aria-valuetext') === 'Picture 29, 1 of 30')
    await p.done()
  },
  async 'new pictures are hung, and moving the element is safe'() {
    const p = await open(3)
    await until(p, () => said.length)
    await p.evaluate(() => m.append(m.images[0].cloneNode()))
    await until(p, () => m.images.length === 4 && m.shadowRoot.querySelector('canvas').getAttribute('aria-valuemax') === '4')
    await p.evaluate(() => { document.body.append(m); m.remove(); document.body.prepend(m) })
    await until(p, () => m.shadowRoot.querySelector('canvas').classList.contains('in'))
    await p.evaluate(() => m.replaceChildren())
    await until(p, () => m.hasAttribute('flat'))
    await p.done()
  },
  async 'one picture, and three hundred'() {
    for (const n of [1, 300]) {
      const p = await open(n)
      await until(p, () => said.length)
      await p.evaluate(n => m.go(n - 1), n); await arrived(p, n - 1)
      await p.done()
    }
  },
  async 'reduced motion gets a flat wall that still opens'() {
    const p = await open(8, { reducedMotion: 'reduce' })
    await until(p, () => m.hasAttribute('flat'))
    assert.ok(await p.evaluate(() => m.images.every(i => i.getBoundingClientRect().height > 0)))
    await p.evaluate(() => m.images[2].click())
    assert.deepEqual(await p.evaluate(() => said.at(-1)), ['open', 2])
    await p.evaluate(() => m.hang(m.images.reverse()))
    assert.equal(await p.evaluate(() => m.images[7].style.order), '7')
    await p.done()
  },
  async 'a lost context falls back to the flat wall'() {
    const p = await open(8)
    await until(p, () => said.length)
    await p.evaluate(() => m.shadowRoot.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext())
    await until(p, () => m.hasAttribute('flat'))
    await p.done()
  },
  async 'a missing picture is reported, not fatal'() {
    const p = await open(3, { expectWarning: true })
    await p.evaluate(() => { const i = new Image(); i.src = 'nope.jpg'; m.append(i) })
    await until(p, () => m.images.length === 4)
    await p.waitForTimeout(1500)
    assert.ok(p.problems.some(t => /1 picture\(s\) could not be loaded/.test(t)))
    await p.evaluate(() => m.go(1)); await arrived(p, 1)
    await p.done()
  },
  async 'the wall follows --wall, and the drawing is not blank'() {
    const p = await open(24)
    await until(p, () => said.length)
    const pixel = () => p.evaluate(() => new Promise(done => requestAnimationFrame(() => { // same frame as the drawing, so the buffer is still there
      const c = document.createElement('canvas').getContext('2d'), s = m.shadowRoot.querySelector('canvas')
      m.up(); requestAnimationFrame(() => { c.drawImage(s, 4, 4, 1, 1, 0, 0, 1, 1); done([...c.getImageData(0, 0, 1, 1).data]) })
    })))
    const day = await pixel()
    await p.evaluate(() => m.style.setProperty('--wall', '#101014')); await p.waitForTimeout(600)
    const night = await pixel()
    assert.ok(day[0] > 180 && night[0] < 60, `${day} then ${night}`)
    await p.done()
  }
}

let failed = 0
const only = process.argv[2], queue = Object.entries(tests).filter(([name]) => !only || name.includes(only))
await Promise.all([1, 2, 3].map(async () => {
  for (let next; (next = queue.shift());) {
    try { await next[1](); console.log('ok   ', next[0]) } catch (e) { failed++; console.log('FAIL ', next[0], '\n', e.message) }
  }
}))
await browser.close()
server.close()
console.log(failed ? `${failed} failed` : 'All passed')
process.exitCode = failed ? 1 : 0
