/*! pocket-museum 1.0.0 | MIT License | (c) 2026 Aryan Saxena | https://aryansaxena.fyi */

// One ramp winds up a round tower, and every picture inside <pocket-museum> hangs beside it.
// Look up from the floor and you see all of them. Walk, and they pass one at a time.
//
// The parts, top to bottom:
//   1. Shaders    a wall, a floor and ceiling, and a bent rectangle for each picture
//   2. Tower      WebGL 2: textures, buffers, one draw() that takes a camera
//   3. PocketMuseum  the custom element: loading, walking, pointer, keyboard, the flat fallback

const TAU = Math.PI * 2
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x))
const ease = x => (x < .5 ? 4 * x * x * x : 1 - Math.pow(2 - 2 * x, 3) / 2)
const approach = (dt, speed) => 1 - Math.exp(-dt * speed)

/* ------------------------------------------------------------------ 1. Shaders */

// The tower has a radius of 1 and stands on the y axis. Angle 0 looks down -z.
const CAMERA = `#version 300 es
precision highp float;
uniform vec3 eye, right, up, ahead;
uniform vec2 zoom;
vec4 see(vec3 p) { p -= eye; return vec4(dot(p, right) * zoom.x, dot(p, up) * zoom.y, 0., dot(p, ahead)); }
vec3 onWall(float a, float y, float r) { return vec3(sin(a) * r, y, -cos(a) * r); }
`
const FRAGMENT = `#version 300 es
precision highp float;
out vec4 color;
`
// The wall colour at height t (0 is the first picture, 1 the last), painted from nine stops
const PAINT = `
uniform vec3 stops[9], plain;
uniform float tint, top;
vec3 paint(float t) {
  float k = tint * smoothstep(-.17, -.075, t * top);
  t = clamp(t, 0., 1.) * 8.;
  int i = int(min(t, 7.));
  return mix(plain, mix(stops[i], stops[i + 1], smoothstep(0., 1., t - float(i))), k);
}
`
const WALL = [`
in vec2 q; out vec2 v; uniform vec2 span;
void main() { v = vec2(q.x * 6.2831853, mix(span.x, span.y, q.y)); gl_Position = see(onWall(v.x, v.y, 1.02)); }
`, `
in vec2 v; uniform float pitch, ledge, floorView, perTurn; ${PAINT}
void main() {
  float turn = v.x / 6.2831853, q = v.y / pitch - turn, f = fract(q) - .5; // f is 0 on the edge of the ramp
  vec3 c = paint(v.y / top);
  float aa = fwidth(q) * .7;
  float lip = smoothstep(.034 + aa, .034 - aa, abs(f));
  float under = smoothstep(-.3, -.034, f) * step(f, -.03), over = smoothstep(.2, .034, f) * step(.03, f);
  float n = perTurn * (floor(q + 1.) + turn), last = perTurn * top / pitch; // the ramp fades in before the first picture and out after the last
  float ends = smoothstep(-7., -1.5, n) * (1. - smoothstep(last + perTurn + 1.5, last + perTurn + 7., n));
  c *= 1. - (.085 * under * under + .03 * over) * ends;
  c = mix(c, mix(c, vec3(ledge), .62), lip * ends);
  c *= mix(1., .93 + .09 * clamp(v.y / top, 0., 1.), floorView);
  color = vec4(c, 1.);
}`]
const DISC = [`
in vec2 q; out vec2 v; uniform float height;
void main() { float a = q.x * 6.2831853; v = vec2(sin(a), cos(a)) * q.y; gl_Position = see(vec3(v.x * 1.02, height, -v.y * 1.02)); }
`, `
in vec2 v; uniform float skylight, ledge; ${PAINT}
void main() {
  float r = length(v);
  vec3 c = paint(skylight > .5 ? 1. : -99.);
  if (skylight > .5) {
    vec3 sky = mix(vec3(1.), c * 1.12, tint * .9);
    float spoke = abs(fract(atan(v.x, v.y) / 6.2831853 * 12.) - .5) / 12. * 6.2831853 * r, aa = fwidth(r);
    float bars = smoothstep(.011, .006, spoke) * step(.2, r) + smoothstep(aa, 0., abs(r - .2) - .006)
      + smoothstep(aa, 0., abs(r - .62) - .005) + smoothstep(.93, .94, r);
    c = mix(sky, mix(c, vec3(ledge * .55), .38), clamp(bars, 0., 1.));
  } else c *= .9 + .05 * r;
  color = vec4(c, 1.);
}`]
const PICTURE = [`
in vec2 q; in vec4 place; in vec4 size; in vec3 light; uniform float shadow; out vec2 v, uv; out vec2 lit;
void main() {
  v = q * 2. - 1.;
  float r = 1. - light.y;
  vec2 m = v * (size.xy * .5 + shadow);
  gl_Position = see(onWall(place.x + m.x / r, place.y + m.y - shadow * .35, r));
  uv = place.zw + vec2(q.x, 1. - q.y) * size.zw;
  lit = light.xz;
}`, `
in vec2 v, uv; in vec2 lit; uniform sampler2D art; uniform float shadow, alpha; uniform vec3 plain;
void main() {
  if (shadow > 0.) { vec2 e = smoothstep(vec2(1.), vec2(.45), abs(v)); color = vec4(0., 0., 0., e.x * e.y * .3 * lit.y); return; }
  color = vec4(mix(plain, texture(art, uv).rgb, lit.x), alpha * lit.y);
}`]

/* -------------------------------------------------------------------- 2. Tower */

const PER_PICTURE = 11 // floats: angle, height, u, v | width, height, u size, v size | brightness, lift, presence

class Tower {
  constructor(canvas, count) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' })
    if (!gl) throw new Error('WebGL 2 is not available')
    this.gl = gl
    this.count = count

    // Everything is measured for 24 pictures a turn. With only a few pictures each turn holds fewer, and they grow to fill it.
    this.perTurn = clamp(Math.ceil(count / 2), 12, 24)
    this.scale = 24 / this.perTurn
    this.step = TAU / this.perTurn
    this.pitch = .345 * this.scale
    this.top = Math.max((count - 1) / this.perTurn * this.pitch, .001)
    this.floor = -1.015 - .135 * this.scale

    this.wall = this.#program(WALL)
    this.disc = this.#program(DISC)
    this.picture = this.#program(PICTURE)

    const strip = n => new Float32Array(Array.from({ length: n + 1 }, (_, i) => [i / n, 0, i / n, 1]).flat())
    const round = this.#buffer(strip(128)), bent = this.#buffer(strip(6))
    this.all = new Float32Array(count * PER_PICTURE)
    this.one = new Float32Array(PER_PICTURE)
    this.allBuffer = this.#buffer(this.all, gl.DYNAMIC_DRAW)
    this.oneBuffer = this.#buffer(this.one, gl.DYNAMIC_DRAW)
    const hung = b => this.#vao(this.picture, [['q', bent, 2, 0, 0], ['place', b, 4, 44, 0], ['size', b, 4, 44, 16], ['light', b, 3, 44, 32]])
    this.wallVao = this.#vao(this.wall, [['q', round, 2, 0, 0]])
    this.discVao = this.#vao(this.disc, [['q', round, 2, 0, 0]])
    this.allVao = hung(this.allBuffer)
    this.oneVao = hung(this.oneBuffer)

    // One sheet holds a small copy of every picture, so the whole tower is a single draw call
    this.columns = Math.ceil(Math.sqrt(count))
    this.rows = Math.ceil(count / this.columns)
    this.cell = 256
    while (this.cell > 32 && this.columns * this.cell > Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE))) this.cell /= 2
    this.anisotropy = gl.getExtension('EXT_texture_filter_anisotropic')
    this.sheet = this.#texture(3)
    gl.texStorage2D(gl.TEXTURE_2D, 4, gl.RGBA8, this.columns * this.cell, this.rows * this.cell)
    this.brush = document.createElement('canvas')
    this.brush.width = this.brush.height = this.cell
    this.brushContext = this.brush.getContext('2d', { willReadFrequently: true })
  }

  #program([vertex, fragment]) {
    const gl = this.gl, program = gl.createProgram(), uniforms = {}
    for (const [type, source] of [[gl.VERTEX_SHADER, CAMERA + vertex], [gl.FRAGMENT_SHADER, FRAGMENT + fragment]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader))
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    for (let i = 0, n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const name = gl.getActiveUniform(program, i).name.replace('[0]', '')
      uniforms[name] = gl.getUniformLocation(program, name)
    }
    return { program, uniforms }
  }

  #buffer(data, usage = this.gl.STATIC_DRAW) {
    const gl = this.gl, b = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, b)
    gl.bufferData(gl.ARRAY_BUFFER, data, usage)
    return b
  }

  #vao({ program }, attributes) {
    const gl = this.gl, vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    for (const [name, buffer, size, stride, offset] of attributes) {
      const at = gl.getAttribLocation(program, name)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.enableVertexAttribArray(at)
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset)
      if (stride) gl.vertexAttribDivisor(at, 1)
    }
    return vao
  }

  #texture(maxLevel) {
    const gl = this.gl, t = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    if (maxLevel) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, maxLevel)
    if (this.anisotropy) gl.texParameterf(gl.TEXTURE_2D, this.anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4)
    return t
  }

  // Puts a small copy of a loaded image on the sheet, and works out how big the picture hangs
  add(p, image) {
    const gl = this.gl, c = this.brushContext, C = this.cell, inner = C * .9375
    const w = image.naturalWidth || 1, h = image.naturalHeight || 1, k = inner / Math.max(w, h)
    p.sw = Math.max(1, Math.round(w * k)); p.sh = Math.max(1, Math.round(h * k))
    const x = (C - p.sw) >> 1, y = (C - p.sh) >> 1, pad = C / 32
    c.imageSmoothingQuality = 'high'
    c.fillStyle = '#fff'
    c.fillRect(0, 0, C, C)
    c.drawImage(image, x, y, p.sw, p.sh)
    const small = c.getImageData(x, y, p.sw, p.sh).data
    const sum = [0, 0, 0]
    for (let i = 0; i < small.length; i += 16) for (let j = 0; j < 3; j++) sum[j] += small[i + j]
    p.average = sum.map(s => s / Math.ceil(small.length / 16) / 255)
    // Smear the edges outwards, so the small mipmaps don't pick up a white rim
    c.drawImage(this.brush, x, y, 1, p.sh, x - pad, y, pad, p.sh)
    c.drawImage(this.brush, x + p.sw - 1, y, 1, p.sh, x + p.sw, y, pad, p.sh)
    c.drawImage(this.brush, 0, y, C, 1, 0, y - pad, C, pad)
    c.drawImage(this.brush, 0, y + p.sh - 1, C, 1, 0, y + p.sh, C, pad)
    gl.bindTexture(gl.TEXTURE_2D, this.sheet)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, (p.id % this.columns) * C, Math.floor(p.id / this.columns) * C, gl.RGBA, gl.UNSIGNED_BYTE, this.brush)

    // Every picture gets about the same area of wall, whatever its shape
    const shape = w / h
    p.w = Math.min(.236, Math.sqrt(.042 * shape))
    p.h = Math.min(.27, p.w / shape)
    p.w = p.h * shape * this.scale
    p.h *= this.scale
  }

  settle() {
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.sheet)
    this.gl.generateMipmap(this.gl.TEXTURE_2D)
  }

  sharp(source) {
    const gl = this.gl, t = this.#texture()
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.generateMipmap(gl.TEXTURE_2D)
    return t
  }

  // The camera at picture number `at`. down goes from 0 (on the ramp) to 1 (on the floor, looking up)
  camera(at, down, spin, width, height) {
    const e = ease(down), yaw = at * this.step + spin * e, tilt = e * Math.PI / 2
    const dx = Math.sin(yaw), dz = -Math.cos(yaw), ct = Math.cos(tilt), st = Math.sin(tilt), away = .8
    const near = Math.min(height * away / .43, width * away / .27) / this.scale // so one picture fits
    const far = Math.min(height, width) * .488 * (-this.floor - .05 - .14 * this.scale) // so the lowest turn fits
    const zoom = Math.exp(Math.log(near) * (1 - e) + Math.log(far) * e), back = (1 - away) * (1 - e)
    return {
      eye: [dx * back, at / this.perTurn * this.pitch * (1 - e) + (this.floor + .05) * e, dz * back],
      right: [-dz, 0, dx], up: [-dx * st, ct, -dz * st], ahead: [dx * ct, st, dz * ct],
      zoom: [2 * zoom / width, 2 * zoom / height], e
    }
  }

  #write(data, offset, p, light) {
    const C = this.cell, col = p.id % this.columns, row = Math.floor(p.id / this.columns)
    data.set([
      p.angle, p.y, (col + ((C - p.sw) >> 1) / C) / this.columns, (row + ((C - p.sh) >> 1) / C) / this.rows,
      p.w, p.h, p.sw / C / this.columns, p.sh / C / this.rows,
      light, p.lift, p.presence
    ], offset)
  }

  draw(cam, order, at, near, look) {
    const gl = this.gl, strip = gl.TRIANGLE_STRIP
    const light = i => 1 - (1 - cam.e) * .22 * Math.min(1, Math.abs(i - at)) // the one you face is brightest
    const use = ({ program, uniforms: u }) => {
      gl.useProgram(program)
      for (const k of ['eye', 'right', 'up', 'ahead']) gl.uniform3fv(u[k], cam[k])
      gl.uniform2fv(u.zoom, cam.zoom)
      gl.uniform3fv(u.plain, look.wall)
      if (u.stops) gl.uniform3fv(u.stops, look.stops)
      if (u.tint) gl.uniform1f(u.tint, look.tint)
      if (u.top) gl.uniform1f(u.top, this.top)
      if (u.ledge) gl.uniform1f(u.ledge, look.wall[0] + look.wall[1] + look.wall[2] > 1.5 ? 1 : .62)
      return u
    }
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

    // Nothing hides anything else inside a round room, so back to front is enough: no depth buffer
    let u = use(this.disc)
    gl.bindVertexArray(this.discVao)
    for (const [height, sky] of [[this.top + .32 * this.scale, 1], [this.floor, 0]]) {
      gl.uniform1f(u.height, height)
      gl.uniform1f(u.skylight, sky)
      gl.drawArrays(strip, 0, 258)
    }

    u = use(this.wall)
    gl.bindVertexArray(this.wallVao)
    gl.uniform2f(u.span, this.floor, this.top + .32 * this.scale)
    gl.uniform1f(u.pitch, this.pitch)
    gl.uniform1f(u.perTurn, this.perTurn)
    gl.uniform1f(u.floorView, cam.e)
    gl.drawArrays(strip, 0, 258)

    u = use(this.picture)
    order.forEach((p, i) => this.#write(this.all, i * PER_PICTURE, p, light(i)))
    gl.bindVertexArray(this.allVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.allBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.all)
    gl.bindTexture(gl.TEXTURE_2D, this.sheet)
    gl.uniform1f(u.alpha, 1)
    for (const shadow of [.02 * this.scale, 0]) {
      gl.uniform1f(u.shadow, shadow)
      gl.drawArraysInstanced(strip, 0, 14, this.count)
    }

    // Sharp copies of the pictures close to you, laid exactly over the small ones
    gl.bindVertexArray(this.oneVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.oneBuffer)
    for (const n of near) {
      this.#write(this.one, 0, n.p, light(n.p.i))
      this.one.set([0, 0], 2)
      this.one.set([1, 1], 6)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.one)
      gl.bindTexture(gl.TEXTURE_2D, n.texture)
      gl.uniform1f(u.alpha, n.fade * look.sharp)
      gl.drawArraysInstanced(strip, 0, 14, 1)
    }
  }

  // Which picture is at (x, y), both from -1 to 1? Follow the ray to the wall. -1 for none.
  hit(cam, order, x, y) {
    const a = x / cam.zoom[0], b = y / cam.zoom[1]
    const d = [0, 1, 2].map(i => cam.ahead[i] + cam.right[i] * a + cam.up[i] * b)
    const A = d[0] ** 2 + d[2] ** 2, B = cam.eye[0] * d[0] + cam.eye[2] * d[2], C = cam.eye[0] ** 2 + cam.eye[2] ** 2 - 1
    if (A < 1e-9) return -1
    const t = (-B + Math.sqrt(B * B - A * C)) / A, h = cam.eye[1] + d[1] * t
    const angle = Math.atan2(cam.eye[0] + d[0] * t, -(cam.eye[2] + d[2] * t)), roomy = cam.e > .5
    return order.findIndex(p => {
      const off = Math.abs(((p.angle - angle) % TAU + 3 * Math.PI) % TAU - Math.PI)
      return p.presence > 0 && off < (roomy ? this.step / 2 : p.w / 2 + .012) && Math.abs(h - p.y) < (roomy ? this.pitch / 2 : p.h / 2 + .012)
    })
  }

  forget(texture) { this.gl.deleteTexture(texture) }
  close() { this.gl.getExtension('WEBGL_lose_context')?.loseContext() }
}

/* ------------------------------------------------------------- 3. The element */

const STYLE = `
:host { display: block; position: relative; height: 600px; overflow: hidden; container-type: size; --wall: #f4f4f2; background: var(--wall) }
:host([hidden]) { display: none }
canvas { display: block; position: absolute; inset: 0; width: 100%; height: 100%; touch-action: pan-y; cursor: grab; outline: none; opacity: 0; transition: opacity .6s }
canvas.in { opacity: 1 }
canvas:focus-visible { box-shadow: inset 0 0 0 3px #111, inset 0 0 0 6px #fff }
#bar { position: absolute; inset: auto 0 0; padding: 16px; display: flex; gap: 16px; align-items: center; justify-content: space-between; pointer-events: none; font: 500 15px/20px system-ui, sans-serif }
#caption { background: #fff; color: #111; border-radius: 22px; padding: 12px 18px; min-width: 0; max-width: 60cqw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
#caption:empty { visibility: hidden }
button { pointer-events: auto; flex: none; font: inherit; border: 0; border-radius: 22px; min-height: 44px; padding: 0 20px; background: #111; color: #fff; cursor: pointer }
button:focus-visible { outline: 3px solid #111; outline-offset: 3px; box-shadow: 0 0 0 3px #fff }
:host([bare]) #bar { display: none }
#probe { position: absolute; visibility: hidden; color: var(--wall); transition: color 1ms }
#flat { display: none }
:host([flat]) { overflow: auto; container-type: normal }
:host([flat]) :is(canvas, #bar) { display: none }
:host([flat]) #flat { display: flex; flex-wrap: wrap; gap: 12px; padding: 12px; align-items: center; justify-content: center }
::slotted(*) { flex: none; max-width: 100% }
::slotted(img) { height: 180px; width: auto; object-fit: contain }
`

export class PocketMuseum extends (globalThis.HTMLElement ?? class { }) {
  static observedAttributes = ['tint', 'aria-label']

  #canvas; #caption; #button; #probe
  #tower = null; #order = []; #byImage = new Map(); #session = null; #images = []
  #at = 0; #goal = 0; #speed = 0          // which picture you stand at, where you are heading, and pictures per second
  #down = 1; #downGoal = 1                // 0 on the ramp, 1 on the floor
  #spin = 0; #turning = 0                 // how far you have turned on the floor, and how fast
  #tint = 0; #wall = [.957, .957, .949]; #stops = new Float32Array(27)
  #flight = 0; #near = []; #loadingSharp = false; #dirty = false; #settled = 0
  #width = 0; #height = 0; #camera = null; #frame = 0; #last = 0; #told; #visible = true; #dragging = false; #rest = 0; #still

  constructor() {
    super()
    const root = this.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>${STYLE}</style><canvas part="canvas" tabindex="0" role="slider"></canvas>
      <div id="bar"><span id="caption" part="caption"></span><button type="button" part="button"></button></div>
      <i id="probe"></i><div id="flat"><slot></slot></div>`
    this.#caption = root.querySelector('#caption')
    this.#button = root.querySelector('button')
    this.#probe = root.querySelector('#probe')
    this.#button.onclick = () => (this.walking ? this.up() : this.go(this.index))
  }

  /* What you can call */

  /** The images, in the order they hang now. */
  get images() { return this.#order.length ? this.#order.map(p => p.image) : this.#images.slice() }
  /** The number of the picture you stand at, from 0. */
  get index() { return Math.round(clamp(this.#goal, 0, Math.max(0, this.#order.length - 1))) }
  /** True on the ramp, false on the floor. */
  get walking() { return !!this.#tower && this.#downGoal < .5 }

  /** Walk to a picture: its number, or the image itself. */
  go(to) {
    const i = typeof to === 'number' ? to : this.images.indexOf(to)
    if (!this.#tower || !(i >= 0)) return
    if (this.#down > .6) { this.#spin = 0; this.#at = clamp(Math.round(i), 0, this.#order.length - 1) }
    this.#goal = clamp(Math.round(i), 0, this.#order.length - 1)
    this.#speed = 0
    this.#downGoal = 0
    this.#wake()
  }

  /** Go down to the floor and look up at all of them. */
  up() {
    this.#downGoal = 1
    this.#speed = 0
    this.#goal = Math.round(this.#goal)
    if (this.#down < .02) this.#spin = 0
    this.#wake()
  }

  /** Hang the same pictures in a new order. Takes a compare function, as in Array.sort, or a full list of the images. */
  hang(order) {
    const now = this.images
    const next = typeof order === 'function' ? now.sort(order) : [...order]
    if (next.length !== now.length || new Set(next).size !== now.length || next.some(img => !now.includes(img))) throw new TypeError('hang() needs every image exactly once')
    this.#images = next
    if (!this.#tower) { // the flat wall
      next.forEach((img, i) => { this.#hung(img).style.order = i })
      return
    }
    this.#order = next.map(img => this.#byImage.get(img))
    this.#dropSharp()
    this.#order.forEach((p, i) => {
      p.i = i
      p.from = [p.angle, p.y]
      const turn = ((i * this.#tower.step - p.angle) % TAU + 3 * Math.PI) % TAU - Math.PI // the short way round
      p.to = [p.angle + turn, i / this.#tower.perTurn * this.#tower.pitch]
    })
    this.#flight = performance.now()
    this.#mixPaint()
    this.#told = undefined
    this.#wake()
  }

  /* Starting and stopping */

  connectedCallback() {
    const session = this.#session = new AbortController(), { signal } = session
    const observers = [
      new MutationObserver(() => queueMicrotask(() => this.#session === session && this.#start())),
      new ResizeObserver(() => this.#measure()),
      new IntersectionObserver(e => { this.#visible = e.at(-1).isIntersecting; this.#wake() })
    ]
    observers[0].observe(this, { childList: true })
    observers[1].observe(this)
    observers[2].observe(this)
    signal.addEventListener('abort', () => observers.forEach(o => o.disconnect()))
    this.#still = matchMedia('(prefers-reduced-motion: reduce)')
    this.#still.addEventListener('change', () => this.#start(), { signal })
    document.addEventListener('visibilitychange', () => this.#wake(), { signal })
    this.#probe.addEventListener('transitionend', () => this.#readWall(), { signal }) // fires when --wall changes, for any reason
    this.addEventListener('click', e => { // on the flat wall
      const img = this.hasAttribute('flat') && e.target.closest?.('img')
      if (img && !this.#say('open', img)) e.preventDefault()
    }, { signal })
    this.#start()
  }

  disconnectedCallback() {
    this.#session?.abort()
    this.#session = null
    this.#stop()
  }

  attributeChangedCallback(name) {
    if (!this.#tower) return
    if (name === 'tint') this.#mixPaint()
    else this.#describe()
    this.#wake()
  }

  #stop() {
    cancelAnimationFrame(this.#frame)
    clearTimeout(this.#rest)
    this.#frame = 0
    this.#tower?.close()
    this.#tower = null
    this.#order = []
    this.#near = []
    this.#loadingSharp = this.#dragging = false
    this.#told = undefined
    this.#dirty = false
    this.#settled = 0
  }

  #start() {
    this.#stop()
    this.#images = [...this.querySelectorAll(':scope > img, :scope > a > img')]
    for (const img of this.#images) this.#hung(img).style.order = ''
    this.#at = this.#goal = this.#speed = this.#spin = this.#flight = this.#tint = 0
    this.#down = this.#downGoal = 1

    // A canvas that lost its context can't have another, so each start gets a fresh one
    const old = this.shadowRoot.querySelector('canvas')
    this.#canvas = old.cloneNode()
    this.#canvas.classList.remove('in')
    old.replaceWith(this.#canvas)

    let flat = this.#still.matches || !this.#images.length
    if (!flat) try { this.#tower = new Tower(this.#canvas, this.#images.length) } catch (error) { console.warn('pocket-museum: showing the flat wall.', error); flat = true }
    this.toggleAttribute('flat', flat)
    if (flat) return

    const tower = this.#tower
    this.#byImage = new Map(this.#images.map((image, i) => [image, {
      image, id: i, i, angle: i * tower.step, y: i / tower.perTurn * tower.pitch, w: 0, h: 0, sw: 1, sh: 1, lift: 0, presence: 0, ready: false
    }]))
    this.#order = [...this.#byImage.values()]
    this.#listen(this.#canvas)
    this.#readWall()
    this.#measure()
    this.#load(tower)
  }

  /* Pictures */

  #hung(img) { return img.parentElement === this || !img.parentElement ? img : img.parentElement }

  async #fetch(url, crossOrigin) {
    const image = new Image()
    if (crossOrigin || new URL(url, document.baseURI).origin !== location.origin && /^https?:/.test(new URL(url, document.baseURI).protocol)) image.crossOrigin = crossOrigin || 'anonymous'
    image.src = url
    await image.decode()
    return image
  }

  // Six at a time, and each one appears on the wall as it arrives
  async #load(tower) {
    const queue = this.#order.slice(), missing = []
    const worker = async () => {
      for (let p; (p = queue.shift());) {
        const url = p.image.dataset.thumb || p.image.currentSrc || p.image.src
        try {
          const image = await this.#fetch(url, p.image.crossOrigin)
          if (this.#tower !== tower) return
          tower.add(p, image)
          p.ready = true
          this.#dirty = true
          this.#mixPaint()
          this.#wake()
        } catch { missing.push(url) }
        if (this.#tower !== tower) return
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker))
    if (missing.length && this.#tower === tower) console.warn(`pocket-museum: ${missing.length} picture(s) could not be loaded. Pictures from another site need CORS headers.`, missing)
  }

  // The ones close to you get a proper copy, nearest first, one at a time
  async #sharpen() {
    if (this.#loadingSharp || this.#down > .55 || this.#flight || Math.abs(this.#goal - this.#at) > 5 || Math.abs(this.#speed) > 9) return
    const T = this.#tower.perTurn, c = Math.round(this.#at), small = Math.min(this.#width, this.#height) < 500
    const wanted = (small ? [0, 1, -1, 2, T, -T] : [0, 1, -1, 2, -2, 3, -3, T, -T, T + 1, T - 1, 1 - T, -1 - T])
      .map(d => this.#order[c + d]).filter(p => p?.ready && !p.blunt)
    this.#near = this.#near.filter(n => wanted.includes(n.p) || this.#tower.forget(n.texture))
    const p = wanted.find(p => !this.#near.some(n => n.p === p))
    if (!p) return
    const tower = this.#tower
    this.#loadingSharp = true
    try {
      const image = await this.#fetch(p.image.dataset.full || p.image.currentSrc || p.image.src, p.image.crossOrigin)
      const k = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
      const bitmap = await createImageBitmap(image, { resizeWidth: Math.max(1, Math.round(image.naturalWidth * k)), resizeHeight: Math.max(1, Math.round(image.naturalHeight * k)), resizeQuality: 'high' })
      if (this.#tower === tower) this.#near.push({ p, texture: tower.sharp(bitmap), fade: 0 })
      bitmap.close()
    } catch { p.blunt = true } // the small copy will do
    if (this.#tower !== tower) return
    this.#loadingSharp = false
    this.#wake()
  }

  #dropSharp() {
    for (const n of this.#near) this.#tower.forget(n.texture)
    this.#near = []
  }

  /* Paint */

  #rgb(css) {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    c.fillStyle = '#f4f4f2'
    c.fillStyle = css
    c.fillRect(0, 0, 1, 1)
    return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).map(x => x / 255)
  }

  #readWall() {
    this.#wall = this.#rgb(getComputedStyle(this.#probe).color)
    this.#mixPaint()
    this.#wake()
  }

  // An average of many colours is mud. This brings its colour back, and thins it with the plain wall like paint with white.
  #pastel(c) {
    const grey = c[0] * .3 + c[1] * .59 + c[2] * .11
    return c.map((x, j) => clamp(grey + (x - grey) * 2.2, 0, 1) * .55 + this.#wall[j] * .45)
  }

  // Nine stops up the tower, each the average of the pictures around it (or their own data-wall colour)
  #mixPaint() {
    if (!this.hasAttribute('tint') || !this.#order.length) return
    const n = this.#order.length, reach = Math.max(2, n / 12)
    for (let k = 0; k < 9; k++) {
      let sum = [0, 0, 0], weight = 0
      this.#order.forEach((p, i) => {
        const own = p.image.dataset.wall, color = own ? (p.wall?.[0] === own ? p.wall : (p.wall = [own, this.#rgb(own)]))[1] : p.average && this.#pastel(p.average)
        const w = Math.exp(-(((i - k / 8 * (n - 1)) / reach) ** 2))
        if (color) { sum = sum.map((s, j) => s + color[j] * w); weight += w }
      })
      this.#stops.set(weight > 1e-6 ? sum.map(s => s / weight) : this.#wall, k * 3)
    }
  }

  /* Time */

  #measure() {
    if (!this.#tower) return
    const { width, height } = this.#canvas.getBoundingClientRect(), ratio = Math.min(devicePixelRatio || 1, 2)
    this.#width = width
    this.#height = height
    const w = Math.round(width * ratio), h = Math.round(height * ratio)
    if (w && h && (this.#canvas.width !== w || this.#canvas.height !== h)) Object.assign(this.#canvas, { width: w, height: h })
    this.#wake()
  }

  #wake() {
    if (!this.#tower || this.#frame) return
    if (this.#visible && !document.hidden && this.#width > 1 && this.#height > 1) this.#frame = requestAnimationFrame(t => this.#tick(t))
    else this.#last = 0
  }

  #tick(now) {
    this.#frame = 0
    const tower = this.#tower, N = this.#order.length, dt = Math.min(.05, (now - (this.#last || now)) / 1000)
    this.#last = now
    let moving = false
    const toward = (from, to, speed, close) => {
      if (Math.abs(to - from) <= close) return to
      moving = true
      return from + (to - from) * approach(dt, speed)
    }

    if (Math.abs(this.#downGoal - this.#down) > .0005) {
      this.#down += clamp(this.#downGoal - this.#down, -dt / 2.2, dt / 2.2)
      moving = true
    } else this.#down = this.#downGoal

    if (!this.#dragging && this.#speed) { // still gliding after you let go
      if (Math.abs(this.#speed) > .1) {
        this.#goal = clamp(this.#goal + this.#speed * dt, 0, N - 1)
        this.#speed *= Math.exp(-dt * 3.2)
      } else {
        this.#speed = 0
        this.#goal = Math.round(this.#goal)
      }
      moving = true
    }
    this.#at = toward(this.#at, this.#goal, this.#dragging ? 18 : Math.abs(this.#goal - this.#at) > 6 ? 2.2 : 3.4, .001)
    if (this.#down > .3) { // the floor never quite stands still
      this.#turning += ((this.#dragging ? 0 : .05) - this.#turning) * approach(dt, 1.5)
      this.#spin += this.#turning * dt
      moving = true
    }
    this.#tint = toward(this.#tint, this.hasAttribute('tint') ? 1 : 0, 1.8, .004)

    if (this.#dirty) { // new pictures arrived: remake the small sizes, but not on every frame
      if (!this.#settled || now - this.#settled > 200) { tower.settle(); this.#settled = now; this.#dirty = false }
      moving = true
    }
    for (const p of this.#order) if (p.ready && p.presence < 1 && !this.#dirty) { p.presence = Math.min(1, p.presence + dt * 2); moving = true }

    if (this.#flight) { // everything comes off the wall and finds its new place
      const t = (now - this.#flight) / 1000, delay = Math.min(.006, 1 / N)
      let flying = false
      for (const p of this.#order) {
        const q = clamp((t - p.i * delay) / 2, 0, 1), e = ease(q)
        if (q < 1) flying = true
        p.angle = p.from[0] + (p.to[0] - p.from[0]) * e
        p.y = p.from[1] + (p.to[1] - p.from[1]) * e
        p.lift = Math.sin(q * Math.PI) * (.1 + .04 * (p.i % 5))
      }
      if (!flying) {
        this.#flight = 0
        for (const p of this.#order) { p.angle = p.i * tower.step; p.lift = 0 }
      }
      moving = true
    }

    for (const n of this.#near) if (n.fade < 1) { n.fade = Math.min(1, n.fade + dt * 3); moving = true }

    this.#camera = tower.camera(this.#at, this.#down, this.#spin, this.#width, this.#height)
    tower.draw(this.#camera, this.#order, this.#at, this.#flight ? [] : this.#near, {
      wall: this.#wall, stops: this.#stops, tint: this.#tint, sharp: clamp((.7 - this.#down) * 4, 0, 1)
    })
    this.#canvas.classList.add('in')
    this.#describe()
    this.#sharpen()
    if (moving) this.#wake()
    else this.#last = 0
  }

  /* Saying what you see */

  #say(type, image) {
    return this.dispatchEvent(new CustomEvent(type, { cancelable: type === 'open', detail: { index: this.images.indexOf(image), image: image ?? null } }))
  }

  #describe() {
    const N = this.#order.length, i = this.#downGoal > .5 ? -1 : clamp(Math.round(this.#at), 0, N - 1), p = this.#order[i], c = this.#canvas
    c.setAttribute('aria-label', this.getAttribute('aria-label') || 'Pictures')
    if (i === this.#told) return
    this.#told = i
    const name = p?.image.alt || ''
    c.setAttribute('aria-valuemin', 0)
    c.setAttribute('aria-valuemax', N)
    c.setAttribute('aria-valuenow', i + 1)
    c.setAttribute('aria-valuetext', p ? `${name ? name + ', ' : ''}${i + 1} of ${N}` : `All ${N}, seen from the floor`)
    this.#caption.textContent = name
    this.#button.textContent = p ? this.getAttribute('label-all') || `See all ${N}` : this.getAttribute('label-walk') || 'Walk the ramp'
    this.#say('look', p?.image)
  }

  #open(i) {
    const image = this.#order[i]?.image
    if (image && this.#say('open', image)) image.closest('a')?.click()
  }

  /* Hands */

  #step(n) { // a push along the ramp, that settles on a picture when you stop
    if (!this.walking) return this.go(0)
    this.#goal = clamp(this.#goal + n, 0, this.#order.length - 1)
    clearTimeout(this.#rest)
    this.#rest = setTimeout(() => { if (!this.#dragging && !this.#speed) { this.#goal = Math.round(this.#goal); this.#wake() } }, 180)
    this.#wake()
  }

  #listen(canvas) {
    let id = null, x0 = 0, x = 0, y0 = 0, time = 0
    const perPicture = () => this.#width * this.#camera.zoom[0] / 2 * this.#tower.step / .8 // how many pixels a picture is from the next
    const under = e => {
      if (!this.#camera || this.#flight) return -1
      const r = canvas.getBoundingClientRect()
      return this.#tower.hit(this.#camera, this.#order, (e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2)
    }

    canvas.onpointerdown = e => {
      if (e.button || id !== null || !this.#camera) return
      id = e.pointerId
      x0 = x = e.clientX
      y0 = e.clientY
      time = e.timeStamp
      this.#speed = 0
      this.#goal = clamp(this.#at, 0, this.#order.length - 1)
    }
    canvas.onpointermove = e => {
      if (e.pointerId !== id) { if (e.pointerType === 'mouse') canvas.style.cursor = under(e) < 0 ? '' : 'pointer'; return }
      if (!this.#dragging) {
        if (Math.abs(e.clientX - x0) < 6) return
        this.#dragging = true
        canvas.setPointerCapture(id)
        canvas.style.cursor = 'grabbing'
      }
      const d = e.clientX - x, dt = Math.max(1, e.timeStamp - time) / 1000
      x = e.clientX
      time = e.timeStamp
      if (this.#down > .5) {
        const turn = -d / (this.#height * .5)
        this.#spin += turn
        this.#turning = clamp(turn / dt, -1.6, 1.6)
      } else {
        const walked = -d / perPicture()
        this.#goal = clamp(this.#goal + walked, 0, this.#order.length - 1)
        this.#speed = this.#speed * .6 + walked / dt * .4
      }
      this.#wake()
    }
    canvas.onpointerup = canvas.onpointercancel = e => {
      if (e.pointerId !== id) return
      id = null
      canvas.style.cursor = ''
      if (this.#dragging) {
        this.#dragging = false
        this.#speed = this.#down > .5 || e.timeStamp - time > 90 ? 0 : clamp(this.#speed, -22, 22)
        if (!this.#speed) this.#goal = Math.round(this.#goal)
      } else {
        this.#goal = Math.round(this.#goal)
        const i = e.type === 'pointerup' && Math.abs(e.clientY - y0) < 8 ? under(e) : -1
        if (i >= 0) this.walking && i === this.index ? this.#open(i) : this.go(i)
      }
      this.#wake()
    }

    // Sideways always walks. Up and down belongs to the page, unless you ask for it with the wheel attribute.
    canvas.addEventListener('wheel', e => {
      if (e.ctrlKey || !this.#camera) return
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY), line = e.deltaMode ? 16 : 1
      if (sideways) {
        e.preventDefault()
        if (this.#down > .5) { this.#spin += e.deltaX * line / this.#height; this.#wake() } else this.#step(e.deltaX * line / perPicture())
      } else if (this.hasAttribute('wheel') && e.deltaY) {
        const forward = e.deltaY > 0, done = forward ? this.walking && this.#goal > this.#order.length - 1.5 : !this.walking
        if (done) return // nothing left that way, so the page scrolls on
        e.preventDefault()
        if (!forward && this.#goal < .5) this.up()
        else this.#step(clamp(e.deltaY * line / 90, -3, 3))
      }
    }, { passive: false })

    canvas.onkeydown = e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      const i = this.index, last = this.#order.length - 1, turn = this.#tower.perTurn, go = n => this.go(clamp(n, 0, last))
      const keys = {
        ArrowRight: () => go(this.walking ? i + 1 : i), ArrowUp: () => go(this.walking ? i + 1 : i),
        ArrowLeft: () => this.walking && (i ? go(i - 1) : this.up()), ArrowDown: () => this.walking && (i ? go(i - 1) : this.up()),
        PageUp: () => go(i + turn), PageDown: () => go(i - turn), Home: () => go(0), End: () => go(last),
        Enter: () => (this.walking ? this.#open(i) : go(i)), ' ': () => (this.walking ? this.#open(i) : go(i))
      }
      const act = e.key === 'Escape' ? this.walking && (() => this.up()) : keys[e.key]
      if (!act) return
      e.preventDefault()
      act()
    }

    canvas.addEventListener('webglcontextlost', e => {
      e.preventDefault()
      if (canvas !== this.#canvas || !this.#tower) return
      this.#stop()
      this.toggleAttribute('flat', true)
    })
  }
}

globalThis.customElements?.get('pocket-museum') ?? globalThis.customElements?.define('pocket-museum', PocketMuseum)
