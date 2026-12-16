// Aero3R range viewer. V2 indexes by HAV mask, V3 indexes by source photo.
const embedded = document.documentElement.hasAttribute('data-studio')
const notifyStage = (event, text) => parent.postMessage({event,text},location.origin)
let asset
const $ = id => document.getElementById(id)
let bytesWire = 0
const MAX_CONCURRENCY = 6
const IDLE_CONCURRENCY = 2
const IDLE_DELAY_MS = 380
const MAX_RAM_CACHE_BYTES = 128 * 1024 * 1024

// Secondary RAM LRU for evicted chunks (instant 0-network revisit)
const ramCache = new Map()
let ramCacheBytes = 0
function cachePut(key, ab) {
  if (ramCache.has(key)) return
  ramCache.set(key, ab)
  ramCacheBytes += ab.byteLength
  while (ramCacheBytes > MAX_RAM_CACHE_BYTES && ramCache.size > 1) {
    const oldest = ramCache.keys().next().value
    ramCacheBytes -= ramCache.get(oldest).byteLength
    ramCache.delete(oldest)
  }
}

async function fetchRange(lo, len, signal) {
  const key = lo + ':' + len
  const hit = ramCache.get(key)
  if (hit) return hit
  const res = await fetch(asset, {
    headers: { Range: 'bytes=' + lo + '-' + (lo + len - 1) },
    signal
  })
  if (res.status !== 206) {
    await res.body?.cancel()
    throw Error('点云分片读取失败，请检查预览服务和场景文件')
  }
  const ab = await res.arrayBuffer()
  if (ab.byteLength !== len) throw Error('分片长度不匹配')
  bytesWire += ab.byteLength
  cachePut(key, ab)
  return ab
}

async function gunzip(ab) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('gzip')
    const stream = new Blob([ab]).stream().pipeThrough(ds)
    return await new Response(stream).arrayBuffer()
  }
  throw Error('当前浏览器不支持原生 DecompressionStream(gzip)')
}

const nextFrame = () => new Promise(r => requestAnimationFrame(r))

async function init() {
  const presets = ['top', 'tilt', 'road', 'closeup']
  if (!embedded) presets.push('ref')
  const T = await import('./three.js')

  const response = await fetch('scenes.json', {cache:'no-store'})
  const catalog = response.status === 404 ? {hav:'hav_fast.lod'} : await response.json()
  const names = Object.keys(catalog)
  const name = new URLSearchParams(location.search).get('scene') || names[0]
  for (const key of names) $('scene').add(new Option(key.toUpperCase(), key, false, key === name))
  $('scene').onchange = () => location.assign('?scene=' + encodeURIComponent($('scene').value))
  if (!names.includes(name)) throw Error('没有该场景，请先运行 build_scenes.py')
  asset = catalog[name]
  document.title = 'Aero3R · ' + name.toUpperCase()
  if (!embedded) $('ref').hidden = name !== 'hav'
  if (name !== 'hav') {
    $('closeup').textContent = '局部 A'
    $('road').textContent = '局部 B'
  }
  const headPrefix = await fetchRange(0, 102400)
  const hLen = new DataView(headPrefix).getUint32(0, true)
  const metaBuf = (4 + hLen <= headPrefix.byteLength)
    ? headPrefix.slice(4, 4 + hLen)
    : await new Blob([headPrefix.slice(4), await fetchRange(headPrefix.byteLength, 4+hLen-headPrefix.byteLength)]).arrayBuffer()
  const meta = JSON.parse(new TextDecoder().decode(metaBuf))
  const isGzip = meta.encoding === 'gzip'
  const decodeBuf = ab => isGzip ? gunzip(ab) : Promise.resolve(ab)

  const canvas = $('cloud'), img = document.querySelector('img')
  let pointScale = 1, highlight = true
  const renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: embedded ? 'default' : 'high-performance' })
  renderer.setClearColor(0xffffff, 1)
  const camera = new T.PerspectiveCamera(meta.fov, 1.375, 0.02, 6)
  const orbit = new T.Quaternion().fromArray(meta.orbit ?? [0,0,0,1])
  const origin = new T.Vector3().fromArray(meta.origin ?? [0,0,0])
  const scene = new T.Scene()

  const sharedId = meta.counts.length
  $('summary').textContent = meta.frames.length + ' 张航拍图像 · ' + sharedId + ' 个 Context'
  const indices = meta.counts.map((_,i) => i)
  const memberships = meta.memberships || Array.from({length:1024},(_,m)=>indices.filter(i=>m & (1<<i)))
  const rows = Math.ceil(memberships.length / 1024)
  const lut = new Uint8Array(1024 * rows * 4)
  const table = new T.DataTexture(lut, 1024, rows)
  table.minFilter = T.NearestFilter
  table.magFilter = T.NearestFilter

  // Zero-copy 12B InterleavedBuffer shader:
  //   position: normalized Int16 vec3 (bytes 0..5)
  //   packed:   Int16 vec3 (bytes 6..11) -> [rg_signed, b, mask]
  const mat = new T.ShaderMaterial({
    uniforms: {
      palette: { value: table },
      filtering: { value: false },
      tinted: { value: false },
      uPointSize: { value: 2.2 }
    },
    vertexShader: `
      attribute vec3 packed;
      uniform sampler2D palette;
      uniform bool tinted, filtering;
      uniform float uPointSize;
      varying vec3 vColor;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position * 0.25, 1.0);
        gl_PointSize = uPointSize;
        float rg = packed.x < 0.0 ? packed.x + 65536.0 : packed.x;
        float g = floor(rg * 0.00390625);
        float r = rg - g * 256.0;
        vec3 rgb = vec3(r, g, packed.y) * 0.0039215686;
        vColor = rgb;
        if (tinted || filtering) {
          float mask = packed.z;
          vec4 entry = texture2D(palette, (vec2(mod(mask,1024.0),floor(mask/1024.0))+0.5)/vec2(1024.0,${rows}.0));
          if (filtering && entry.a < 0.1) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float l = dot(rgb, vec3(0.25, 0.6, 0.15));
          if (tinted) {
            // LUT alpha encodes 0 hidden, 1 gray, 2 local, 3 shared.
            // Map each class into its own depth interval, preserving depth
            // order within it. Keep clipped points outside the frustum.
            float priority = floor(entry.a * 3.0 + 0.5);
            bool selected = priority >= 2.0;
            if (abs(gl_Position.z) <= gl_Position.w) {
              float band = 3.0 - max(1.0, priority);
              gl_Position.z = (gl_Position.z * 0.999998 + 2.0 * (band - 1.0) * gl_Position.w) / 3.0;
            }
            vColor = selected ? entry.rgb * (0.52 + 0.93 * l) + rgb * 0.06 : vec3(0.79 + 0.2 * l);
          }
        }
      }`,
    fragmentShader: `
      varying vec3 vColor;
      void main() { gl_FragColor = vec4(vColor, 1.0); }`
  })

  // Dynamic RenderTarget (low-res while dragging, original 2200x1600 HD budget when settled!)
  let rtW = 1, rtH = 1
  const rt = new T.WebGLRenderTarget(1, 1, {
    depthTexture: new T.DepthTexture(1, 1),
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter
  })
  // Precomputed 8-tap EDL (ZERO sin/cos per pixel!)
  const edlMat = new T.ShaderMaterial({
    uniforms: {
      colors: { value: rt.texture },
      depths: { value: rt.depthTexture },
      layered: mat.uniforms.tinted,
      uStep: { value: new T.Vector2(3 / 2200, 3 / 1600) }
    },
    vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      varying vec2 v;
      uniform sampler2D colors, depths;
      uniform vec2 uStep;
      uniform bool layered;
      // Recover camera depth within each layer. Other-layer neighbors
      // contribute no shading, just like empty pixels in isolation mode.
      float eye(float z, float centerZ) {
        if (layered) {
          if (z >= 1.0 || floor(z * 3.0) != floor(centerZ * 3.0)) return 6.0;
          z = (fract(z * 3.0) - 0.5) / 0.999998 + 0.5;
        }
        return 0.12 / (6.0 - z * 5.98);
      }
      void main() {
        vec3 c = texture2D(colors, v).rgb;
        float z = texture2D(depths, v).r;
        if (z >= 1.0) { gl_FragColor = vec4(c, 1.0); return; }
        float d = eye(z, z), invD = 1.0 / d, sum = 0.0;
        sum += clamp((d - eye(texture2D(depths, v + vec2( 1.0,  0.0) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2( 0.707107,  0.707107) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2( 0.0,  1.0) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2(-0.707107,  0.707107) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2(-1.0,  0.0) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2(-0.707107, -0.707107) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2( 0.0, -1.0) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        sum += clamp((d - eye(texture2D(depths, v + vec2( 0.707107, -0.707107) * uStep).r, z)) * invD - 0.0006, 0.0, 0.018);
        gl_FragColor = vec4(c * exp(-2.75 * sum), 1.0);
      }`
  })
  const overlay = new T.Scene(), flat = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  overlay.add(new T.Mesh(new T.PlaneGeometry(2, 2), edlMat))

  // Chunk registry:
  //   tier 0 = instant global sample
  //   tier 1 = up to eight overview slabs
  //   tier 2 = stationary overview detail
  //   tiers 3..7 = progressive local detail
  const instantPart = {
    off: meta.instant[0], clen: meta.instant[1], n: meta.instant[2],
    tier: 0, center: new T.Vector3(0, 0, 0), box: null, last: 0, object: null, loading: false
  }
  const slabParts = meta.slabs.map(([off, clen, n, lo, hi]) => {
    const box = new T.Box3(new T.Vector3(...lo), new T.Vector3(...hi))
    const c = box.getCenter(new T.Vector3())
    return { off, clen, n, tier: 1, center: c, box, last: 0, object: null, loading: false }
  })
  const superTiles = meta.superTiles.map(([xyz, sz, levels]) => {
    const c = new T.Vector3(...xyz)
    const box = new T.Box3().setFromCenterAndSize(c, new T.Vector3(...sz))
    const radius = new T.Vector3(...sz).length() * 0.5
    return {
      center: c, box, radius,
      levels: levels.map(([off, clen, n], lv) => ({
        off, clen, n, tier: lv + 2, center: c, box, last: 0, object: null, loading: false
      }))
    }
  })

  // Old scene files lack fraction metadata. Infer level boundaries from the
  // actual chunk sizes, including the global sample stored outside the tiles.
  const baseN = instantPart.n + slabParts.reduce((sum,p)=>sum+p.n,0)
  const levelsN = superTiles[0].levels.map((_,i)=>superTiles.reduce((sum,t)=>sum+t.levels[i].n,0))
  const sceneN = levelsN.reduce((a,b)=>a+b,baseN)
  let cumulative = baseN
  const fractions = meta.fractions || levelsN.map(n=>(cumulative+=n)/sceneN)
  const baseFraction = baseN/sceneN
  let requestedPoints = 0, adaptive = !embedded
  function overviewRatio() { return 1 / Number($('density').value) }
  function updateEstimate() {
    const n = Math.round(sceneN * overviewRatio())
    $('estimate').textContent = !$('detail').checked ? '基础预览' : '约 ' + (n/1e4).toFixed(1) + ' 万点'
    if (embedded) notifyStage('estimate', $('detail').checked ? (n/1e6).toFixed(2)+'M overview points' : (baseN/1e6).toFixed(2)+'M overview points')
    $('estimate').title = '全景顶点数据约 ' + (n*12/1e6).toFixed(0) + ' MB，分块读取量可能更高'
  }
  updateEstimate()

  // When a requested density falls between two stored layers, sample across
  // the entire boundary layer. A prefix would bias results toward early photos.
  function sampleLayer(part) {
    const count = part.draw ?? part.n
    if (part.rendered === count) return count
    const g = part.object.geometry
    if (g.index) g.dispose()
    if (count === part.n) g.setIndex(null)
    else {
      const ids = part.n < 65535 ? new Uint16Array(count) : new Uint32Array(count)
      for (let i=0; i<count; i++) ids[i] = Math.floor((i+.5)*part.n/count)
      g.setIndex(new T.BufferAttribute(ids,1))
    }
    part.rendered = count
    return count
  }

  const loadedParts = new Set()
  const frustum = new T.Frustum(), center = new T.Vector3()
  const projMat = new T.Matrix4()

  let mode = 'top', pitch = 0, angle = 0, d = 1
  let moving = false, held = false, timer = 0, idleTimer = 0
  let drag = null, raf = 0, epoch = 0, job = null, idleJob = null
  let wanted = new Set(), idleQueue = [], resident = 0
  let scanning = false, enriching = false
  let lastMovingFlag = null

  // ZERO-COPY GPU ATTACH (0 JS loops, 1 single InterleavedBuffer VBO!)
  function attachZeroCopy(part, rawBuf) {
    if (part.object) return
    const g = new T.BufferGeometry()
    const ib = new T.InterleavedBuffer(new Int16Array(rawBuf), 6)
    g.setAttribute('position', new T.InterleavedBufferAttribute(ib, 3, 0, true))
    g.setAttribute('packed', new T.InterleavedBufferAttribute(ib, 3, 3, false))
    const o = new T.Points(g, mat)
    o.frustumCulled = false
    part.rendered = 0
    part.object = o
    scene.add(o)
    loadedParts.add(part)
    resident += part.n
  }

  // State 2 (low-res smooth drag) <-> State 3 (original 2200x1600 HD stationary sharpness!)
  function syncViewportSize() {
    const cw = Math.max(embedded ? 1 : 320, canvas.clientWidth || 1100)
    const ch = Math.max(embedded ? 1 : 240, canvas.clientHeight || 800)
    const dpr = window.devicePixelRatio || 1
    let w, h
    if (moving) {
      const s = Math.min(1.0, Math.max(0.72, dpr * 0.72))
      w = Math.round(cw * s)
      h = Math.round(ch * s)
    } else {
      // Stationary HD: uniform scale capped at 2200x1600 so w/h ALWAYS matches cw/ch (no horizontal squish)
      const saver = embedded && !$('detail').checked
      const maxScale = Math.min(2200 / cw, 1600 / ch)
      const desired = saver ? Math.min(dpr, 1.5) : Math.max(2.0, dpr)
      const s = Math.min(desired, maxScale)
      w = Math.max(1, Math.round(cw * s))
      h = Math.max(1, Math.round(ch * s))
    }
    if (w !== rtW || h !== rtH || moving !== lastMovingFlag) {
      rtW = w; rtH = h; lastMovingFlag = moving
      renderer.setSize(w, h, false)
      rt.setSize(w, h)
      camera.aspect = cw / ch
      if (embedded) camera.zoom = Math.min(1,camera.aspect/1.375)
      camera.updateProjectionMatrix()
      // Exact EDL kernel radius proportional to original 3px @ 2200x1600
      const stepPx = 3.0 * (w / 2200)
      edlMat.uniforms.uStep.value.set(stepPx / w, stepPx / h)
    }
  }

  const adaptiveBadge = document.createElement('span')
  adaptiveBadge.className = 'adaptive-badge'
  adaptiveBadge.textContent = 'Adaptive'

  function paint() {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      img.hidden = mode !== 'ref'
      for (const id of presets) $(id).setAttribute('aria-pressed', mode === id)
      if (mode === 'ref') { if (!img.src) img.src='hav.png'; drawCameras(); $('state').textContent = embedded ? 'HAV · Appendix' : '附录原图 · HAV'; return }

      syncViewportSize()

      // Match Codex's crisp 2.2px @ 1600p stationary point size, scaled accurately to rtH!
      const basePt = moving ? 1.5 : embedded && !$('detail').checked ? 2.7 : 2.2
      mat.uniforms.uPointSize.value = Math.max(1.2, basePt * (rtH / 1600)) * pointScale

      // Visibility & Front-to-Back Early-Z sort
      let total = 0, extra = 0
      const maxMovingTier = 1
      for (const p of loadedParts) {
        const vis = wanted.has(p) && (!moving || p.tier <= maxMovingTier) && (!held || p.tier < 2)
        p.object.visible = vis
        if (vis) {
          const drawn = sampleLayer(p)
          total += drawn
          if (p.tier >= 2) extra += drawn
          p.object.renderOrder = p.tier === 0 ? 0 : Math.min(999, Math.round(camera.position.distanceToSquared(p.center) * 200))
        }
      }

      if (total) {
        $('msg').hidden = true
      }

      const effect = $('edl').checked && !moving
      renderer.setRenderTarget(effect ? rt : null)
      renderer.render(scene, camera)
      if (effect) {
        renderer.setRenderTarget(null)
        renderer.render(overlay, flat)
      }
      drawCameras()

      const status = moving ? '拖动预览' : held ? '未加密' : scanning ? '局部加密中' : enriching ? '静止补密中' : idleQueue.some(p=>!p.object) ? '基础预览' : '高清就绪'
      if (embedded) {
        const loadingDetail = adaptive && d < 1 && (scanning || enriching)
        const tag = !total ? 'Loading' : moving ? 'Orbit' : held ? 'Base' : loadingDetail ? 'Loading detail'
          : scanning ? 'Loading' : enriching ? 'Refining' : idleQueue.some(p=>!p.object) ? 'Preview' : 'Ready'
        const state = $('state')
        state.textContent = tag + ' · ' + (total/1e6).toFixed(2) + 'M points'
        if (adaptive) state.append(adaptiveBadge)
        return
      }
      $('state').textContent =
        `${status} · ${(total / 1e4).toFixed(1)} 万点` +
        (extra ? ` (补密 +${(extra / 1e4).toFixed(1)} 万)` : '') +
        ` · 已读取 ${(bytesWire / 1e6).toFixed(1)} MB`
    })
  }

  function trim() {
    if (resident <= requestedPoints * 1.20) return
    const spare = []
    for (const p of loadedParts) {
      if (p.tier > 1 && p.last !== epoch && !wanted.has(p)) spare.push(p)
    }
    spare.sort((a, b) => a.last - b.last)
    for (const p of spare) {
      if (resident <= requestedPoints * 1.08) break
      scene.remove(p.object)
      p.object.geometry.dispose()
      p.object = null
      loadedParts.delete(p)
      resident -= p.n
    }
  }

  // State 4: Sustained Idle Background Enrichment (throttled repaint -> ~10x faster, instant abort)
  async function startIdleRefine(ticket) {
    if (epoch !== ticket || moving || mode === 'ref' || !idleQueue.length) return
    // Include already resident chunks even when only some survived an interruption.
    const pending = []
    for (const p of idleQueue) {
      if (p.object) { p.last = ticket; wanted.add(p) }
      else if (p.n) pending.push(p)
    }
    if (!pending.length) { paint(); return }

    idleJob = new AbortController()
    const signal = idleJob.signal
    enriching = true
    paint()

    const batchSize = Math.max(14, Math.ceil(pending.length/9))
    let cursor = 0, attachedSincePaint = 0, lastPaintAt = performance.now()
    async function idleWorker() {
      while (cursor < pending.length && epoch === ticket && !moving && !signal.aborted) {
        const part = pending[cursor++]
        if (part.object || part.loading === ticket) continue
        part.loading = ticket
        try {
          const buf = await fetchRange(part.off, part.clen, signal)
          if (epoch !== ticket || moving || signal.aborted) return
          const rawBuf = await decodeBuf(buf)
          if (epoch !== ticket || moving || signal.aborted) return
          attachZeroCopy(part, rawBuf)
          part.last = ticket
          wanted.add(part)
          trim()
          attachedSincePaint++
          const now = performance.now()
          // Avoid repainting a large overview for each small tile.
          if (attachedSincePaint >= batchSize || (attachedSincePaint >= 8 && now - lastPaintAt > 450)) {
            attachedSincePaint = 0
            lastPaintAt = now
            paint()
            await nextFrame()
          }
        } catch (e) {
          if (!signal.aborted) fail(e)
        } finally {
          if (part.loading === ticket) part.loading = false
        }
      }
    }

    const workers = Array.from({ length: Math.min(IDLE_CONCURRENCY, pending.length) }, idleWorker)
    await Promise.all(workers)
    if (epoch === ticket) { enriching = false; paint() }
  }

  // Foreground fast parallel streaming (State 1 Fast Open & State 5 Local Zoom)
  async function refine(ticket) {
    job = new AbortController()
    const signal = job.signal
    const pending = []
    for (const p of wanted) {
      if (!p.object && p.loading !== ticket && p.n > 0) pending.push(p)
    }

    if (pending.length) {
      pending.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier
        return a.center.distanceToSquared(center) - b.center.distanceToSquared(center)
      })
      scanning = true
      paint()

      let cursor = 0, fgBatch = 0, fgLastPaint = performance.now()
      async function worker() {
        while (cursor < pending.length && epoch === ticket && !signal.aborted) {
          const part = pending[cursor++]
          if (part.object || part.loading === ticket) continue
          part.loading = ticket
          try {
            const buf = await fetchRange(part.off, part.clen, signal)
            if (epoch !== ticket || signal.aborted) return
            const rawBuf = await decodeBuf(buf)
            if (epoch !== ticket || signal.aborted) return
            attachZeroCopy(part, rawBuf)
            trim()
            fgBatch++
            const now = performance.now()
            // Immediate first paint on Tier 0; throttle subsequent HD repaints during heavy closeup bursts
            if (part.tier === 0 || fgBatch >= 8 || now - fgLastPaint > 160) {
              fgBatch = 0
              fgLastPaint = now
              paint()
            }
          } catch (e) {
            if (!signal.aborted) fail(e)
          } finally {
            if (part.loading === ticket) part.loading = false
          }
        }
      }

      const workers = Array.from({ length: Math.min(MAX_CONCURRENCY, pending.length) }, worker)
      await Promise.all(workers)
    }

    if (epoch !== ticket || signal.aborted) return
    scanning = false
    paint()

    // Once foreground is ready & user stays still -> trigger State 4 Idle Progressive Enrichment!
    if (!moving && idleQueue.length) {
      clearTimeout(idleTimer)
      const allResident = idleQueue.every(p => !!p.object)
      if (allResident) startIdleRefine(ticket)
      else idleTimer = setTimeout(() => startIdleRefine(ticket), IDLE_DELAY_MS)
    }
  }

  // Unified LOD planner across States 1..5
  function update() {
    epoch++
    clearTimeout(idleTimer)
    job?.abort()
    idleJob?.abort()
    scanning = false
    enriching = false
    if (mode === 'ref') { paint(); return }

    syncViewportSize()
    camera.rotation.set(pitch, 0, angle, 'ZXY')
    camera.quaternion.premultiply(orbit)
    camera.position.set(0, 0, d).applyQuaternion(camera.quaternion).add(center)
    camera.updateMatrixWorld()
    projMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(projMat)

    wanted = new Set()
    idleQueue = []

    // Keep navigation lightweight even for the largest scenes.
    instantPart.last = epoch
    wanted.add(instantPart)

    requestedPoints = baseN
    for (const s of slabParts) {
      if (s.n && frustum.intersectsBox(s.box)) {
        s.last = epoch
        wanted.add(s)
      }
    }

    // At overview, every visible tile gets the same fraction. Zoom increases
    // density with projected area, bounded relative to scene size and visibility.
    const overviewDetail = $('detail').checked
    const zoomDetail = adaptive && d < 1 && (embedded || overviewDetail)
    if (!moving && (overviewDetail || zoomDetail)) {
      const tiles = superTiles.filter(t=>frustum.intersectsBox(t.box))
      const visibleN = tiles.reduce((sum,t)=>sum+t.levels.reduce((n,p)=>n+p.n,0),0)
      const ratio = overviewDetail ? overviewRatio() : baseFraction
      const limit = (1.5*ratio*sceneN-baseN)/Math.max(1,visibleN)
      const target = zoomDetail ? Math.max(ratio, Math.min(1, ratio/(d*d), baseFraction+limit*(1-baseFraction))) : ratio
      tiles.sort((a,b)=>a.center.distanceToSquared(center)-b.center.distanceToSquared(center))
      for (let lv=0; lv<fractions.length; lv++) {
        const lower = lv ? fractions[lv-1] : baseFraction
        if (lower >= target-1e-5) break
        const width = fractions[lv]-lower
        if (width<=0) continue
        const portion = target >= fractions[lv]-1e-5 ? 1 : (target-lower)/width
        for (const tile of tiles) {
          const p = tile.levels[lv]
          p.draw = Math.round(p.n * portion)
          if (!p.draw) continue
          p.last = epoch
          requestedPoints += p.n
          if (p.object || d < .95) wanted.add(p)
          else idleQueue.push(p)
        }
      }
    }
    if (!moving) { trim(); refine(epoch) }
    paint()
  }

  function preset(id) {
    clearTimeout(timer); clearTimeout(idleTimer)
    moving = false; mode = id; center.copy(origin); angle = 0; pitch = id === 'tilt' ? 0.78 : 0; d = 1
    if (name !== 'hav' && (id === 'closeup' || id === 'road')) {
      center.fromArray(meta.targets[id === 'road' ? 1 : 0]); d = 0.25; pitch = id === 'road' ? 0.39 : 0
    } else if (id === 'closeup') { center.set(0.029, 0.015, 0); d = 0.228 }
    else if (id === 'road') { center.set(-0.067, -0.034, 0); d = 0.25; pitch = 0.39 }
    update()
  }
  function motion() {
    clearTimeout(timer); clearTimeout(idleTimer)
    mode = 'free'; moving = true; update()
    timer = setTimeout(() => { moving = false; update() }, 140)
  }

  // ---- Context Multi-Select LUT (exact parity with Codex) ----
  const palette = ['#1962dc', '#bc3067', '#009572', '#8344d8', '#b38b00', '#069abf', '#c23131', '#689522', '#34428b', '#ab499f']
  const orange = '#f48112'
  for (let i=palette.length; i<sharedId; i++) {
    const hue = (i*137.508)%360
    palette.push('#'+new T.Color().setHSL((hue>15 && hue<45 ? hue+35 : hue)/360, .69, .44, T.SRGBColorSpace).getHexString())
  }
  const overlap = indices.map(()=>0)
  for (const [photo] of meta.frames) {
    const ids = memberships[photo]
    if (ids.includes(0)) for (const i of ids) overlap[i]++
  }
  const defaults = name === 'hav' ? [0,2,8] : indices.slice().sort((a,b)=>overlap[b]-overlap[a]).slice(0,3)
  const options = meta.counts.map((n, i) => {
    const label = document.createElement('label')
    label.className = 'item'; label.style.setProperty('--hue', palette[i])
    label.innerHTML = '<input type="checkbox" value="' + i + '"><b>C' + (meta.contextIds?.[i] ?? i) + '</b><span>' + n + '</span>'
    $('list').append(label)
    const input = label.firstElementChild
    input.onchange = () => { $('color').checked = true; groups() }
    return input
  })
  // Filters only change the list. Bulk actions affect the shown groups.
  let shownIds = []
  function filterGroups(reset=false) {
    const query = $('search').value.trim().toLowerCase()
    const chosen = $('chosen').getAttribute('aria-pressed') === 'true'
    const ranges = query.replace(/\s*-\s*/g,'-').split(/[,，\s]+/).filter(Boolean)
      .map(token=>/^c?(\d+)(?:-c?(\d+))?$/.exec(token)).filter(Boolean)
    shownIds = indices.filter(i=>{
      const id = meta.contextIds?.[i] ?? i
      const match = !query || ranges.some(([,a,b])=>b ? id>=+a && id<=+b : id===+a)
      const show = match && (!chosen || options[i].checked)
      options[i].parentElement.hidden = !show
      return show
    })
    const filtered = !!query || chosen
    $('matches').hidden = !filtered
    $('matches').textContent = embedded ? shownIds.length+' matches' : shownIds.length ? '显示 '+shownIds.length+' 组' : '无匹配组'
    if (filtered) {
      const clear = document.createElement('button')
      clear.textContent = embedded ? 'Reset filter' : '重置筛选'
      clear.onclick = resetFilters
      $('matches').append(clear)
    }
    $('all').textContent = embedded ? (filtered ? 'Select' : 'All') : filtered ? '选中结果' : '全部选中'
    $('none').textContent = embedded ? 'Clear' : filtered ? '取消结果' : '全部清空'
    $('all').disabled = !shownIds.some(i=>!options[i].checked)
    $('none').disabled = !shownIds.some(i=>options[i].checked)
    if (reset) $('list').scrollTop = 0
  }
  function resetFilters() {
    $('search').value = ''
    $('chosen').setAttribute('aria-pressed',false)
    filterGroups(true)
  }
  $('search').oninput = ()=>filterGroups(true)
  $('chosen').onclick = ()=>{
    $('chosen').setAttribute('aria-pressed',$('chosen').getAttribute('aria-pressed')!=='true')
    filterGroups(true)
  }
  let selected = 0
  function category(photo) {
    let id = -1
    for (const i of memberships[photo]) {
      if (!options[i].checked) continue
      if (id >= 0) return sharedId
      id = i
    }
    return id
  }
  function groups() {
    filterGroups()
    selected = options.filter(el => el.checked).length
    const sharedOnly = $('common').checked && (!embedded || $('color').checked)
    let count = 0, shared = 0
    for (const [m] of meta.frames) {
      const id = category(m)
      if (id >= 0) count++
      if (id === sharedId) shared++
    }
    $('count').textContent = (embedded ? '' : '已选 ') + selected + ' / ' + sharedId
    $('unique').textContent = count; $('shared').textContent = shared
    const empty = !selected || (sharedOnly && !shared)
    $('empty').hidden = !empty
    $('empty').textContent = embedded ? (!selected ? 'Select a context.' : 'No shared images.') : !selected ? '请选择至少一组。' : '所选组没有共享照片。'
    for (let m = 0; m < memberships.length; m++) {
      const id = category(m)
      const hex = id === sharedId ? (highlight ? orange : palette[memberships[m].find(i=>options[i].checked)]) : palette[id] || '#ffffff'
      const code = parseInt(hex.slice(1), 16)
      const hide = sharedOnly ? id !== sharedId : ($('isolate').checked && id < 0)
      const priority = hide ? 0 : id < 0 ? 1 : id === sharedId ? 3 : 2
      lut.set([code >> 16, (code >> 8) & 255, code & 255, priority * 85], m * 4)
    }
    table.needsUpdate = true
    mat.uniforms.tinted.value = $('color').checked && !!selected
    mat.uniforms.filtering.value = (!embedded || $('color').checked) && !!selected && !empty && ($('isolate').checked || sharedOnly)
    if (!embedded && mode === 'ref') preset('top')
    paint()
  }
  function selectGroups(m, activate = true) {
    options.forEach((el, i) => el.checked = m.includes(i))
    if (activate) $('color').checked = !!m.length
    $('common').checked = false
    if (!m.length) $('isolate').checked = false
    groups()
  }
  function bulk(checked) {
    for (const i of shownIds) options[i].checked=checked
    selectGroups(indices.filter(i=>options[i].checked))
  }
  $('all').onclick = () => bulk(true)
  $('none').onclick = () => bulk(false)
  $('defaults').onclick = () => { resetFilters(); selectGroups(defaults) }
  $('toggle').onclick = () => {
    const panel = $('panel')
    panel.hidden = !panel.hidden
    $('toggle').setAttribute('aria-expanded', !panel.hidden)
    $('toggle').textContent = embedded ? (panel.hidden ? 'Show panel' : 'Hide panel') : panel.hidden ? '← 展开侧栏' : '收起侧栏 →'
  }
  for (const id of ['color', 'cams', 'isolate', 'common']) {
    $(id).onchange = () => {
      if ($(id).checked && !selected) options.forEach(el => el.checked = true)
      if (id === 'color' && !$('color').checked) { $('isolate').checked = false; $('common').checked = false }
      if ((id === 'common' || id === 'isolate') && $(id).checked) $('color').checked = true
      groups()
    }
  }

  // ---- Zero-GC O(N) Grid-Thinned Batched 2D Camera Frustums ----
  const layer = $('frusta'), ctx = layer.getContext('2d')
  const numFrames = meta.frames.length
  const frameMasks = new Uint16Array(numFrames)
  const frameVerts = new Float32Array(numFrames * 15)
  for (let i = 0; i < numFrames; i++) {
    frameMasks[i] = meta.frames[i][0]
    const f = meta.frames[i][1]
    for (let v = 0; v < 5; v++) {
      const o = i * 15 + v * 3
      frameVerts[o] = f[v][0]; frameVerts[o + 1] = f[v][1]; frameVerts[o + 2] = f[v][2]
    }
  }
  // Evaluate each scene in a common top view. The sixth neighbor is more
  // robust than the nearest when several images share a camera center.
  function frustumDefault() {
    const focal = 330 / Math.tan(meta.fov * Math.PI / 360)
    const inverse = orbit.clone().invert()
    function projectTop(point) {
      const {x,y,z} = new T.Vector3().fromArray(point).sub(origin).applyQuaternion(inverse)
      return [x*focal/(1-z), y*focal/(1-z)]
    }
    const centers = meta.frames.map(([, points])=>projectTop(points[0]))
    const spacing = [], radii = []
    const step = Math.max(1, Math.ceil(centers.length / 192))
    const near = new Float64Array(6)
    for (let i=0; i<centers.length; i+=step) {
      const [cx,cy] = centers[i]
      near.fill(Infinity)
      for (let j=0; j<centers.length; j++) {
        if (i===j) continue
        const dx = centers[j][0]-cx, dy = centers[j][1]-cy
        const d2 = dx*dx + dy*dy
        if (d2 >= near[5]) continue
        let k = 5
        while (k>0 && d2 < near[k-1]) { near[k] = near[k-1]; k-- }
        near[k] = d2
      }
      if (Number.isFinite(near[5])) spacing.push(Math.sqrt(near[5]))
      let radius = 0
      for (const corner of meta.frames[i][1].slice(1)) {
        const [x,y] = projectTop(corner)
        radius = Math.max(radius, Math.hypot(x-cx,y-cy))
      }
      radii.push(Math.min(35,Math.max(10,radius)))
    }
    const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)]
    const target = Math.min(26,9 + .38*(median(spacing) ?? 25))
    const radius = median(radii) ?? 16
    return {scale: Math.round(20*target/radius)/20, radius}
  }
  const sceneFrustum = frustumDefault()
  const scaleInput = $('scale')
  scaleInput.value = sceneFrustum.scale
  scaleInput.addEventListener('input', ()=>$('autoScale').setAttribute('aria-pressed','false'))
  $('autoScale').onclick = () => {
    scaleInput.value = sceneFrustum.scale
    $('autoScale').setAttribute('aria-pressed','true')
    drawCameras()
  }
  const projX = new Float32Array(5), projY = new Float32Array(5), projZ = new Float32Array(5)
  const camPool = []

  function drawCameras() {
    const enabled = $('cams').checked && mode !== 'ref'
    layer.hidden = !enabled
    const scale = +$('scale').value
    $('factor').textContent = scale.toFixed(2).replace(/0$/, '') + ' ×'
    if (!enabled) { $('camInfo').textContent = '开启相机视锥可单独查看所选组的拍摄方向。'; return }
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    const px = Math.min(2.5, Math.max(2, window.devicePixelRatio || 1))
    const lw = Math.round(w * px), lh = Math.round(h * px)
    if (layer.width !== lw || layer.height !== lh) { layer.width = lw; layer.height = lh }
    ctx.setTransform(px, 0, 0, px, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'

    camera.updateMatrixWorld()
    projMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    const e = projMat.elements
    const commonOnly = $('common').checked && (!embedded || $('color').checked)
    const halfW = w * 0.5, halfH = h * 0.5

    camPool.length = 0
    for (let i = 0; i < numFrames; i++) {
      const id = category(frameMasks[i])
      if (id < 0 || (commonOnly && id !== sharedId)) continue
      let clipped = false
      const base = i * 15
      for (let v = 0; v < 5; v++) {
        const vx = frameVerts[base + v * 3], vy = frameVerts[base + v * 3 + 1], vz = frameVerts[base + v * 3 + 2]
        const invW = 1 / (e[3] * vx + e[7] * vy + e[11] * vz + e[15])
        const nx = (e[0] * vx + e[4] * vy + e[8] * vz + e[12]) * invW
        const ny = (e[1] * vx + e[5] * vy + e[9] * vz + e[13]) * invW
        const nz = (e[2] * vx + e[6] * vy + e[10] * vz + e[14]) * invW
        if (nz <= -1 || nz >= 1 || (v === 0 && (nx < -1 || nx > 1 || ny < -1 || ny > 1))) { clipped = true; break }
        projX[v] = (1 + nx) * halfW
        projY[v] = (1 - ny) * halfH
        projZ[v] = nz
      }
      if (clipped) continue
      const ox = projX[0], oy = projY[0]
      let len = 0
      for (let v = 1; v < 5; v++) {
        const dlen = Math.hypot(projX[v] - ox, projY[v] - oy)
        if (dlen > len) len = dlen
      }
      if (len < 1e-4) continue
      const r = scale * Math.min(35, Math.max(10, len))
      const k = r / len
      camPool.push({
        ox, oy, oz: projZ[0], r, id,
        x1: ox + (projX[1] - ox) * k, y1: oy + (projY[1] - oy) * k,
        x2: ox + (projX[2] - ox) * k, y2: oy + (projY[2] - oy) * k,
        x3: ox + (projX[3] - ox) * k, y3: oy + (projY[3] - oy) * k,
        x4: ox + (projX[4] - ox) * k, y4: oy + (projY[4] - oy) * k
      })
    }

    // Reserve crowded screen cells for shared camera markers first.
    camPool.sort((a, b) => Number(b.id === sharedId) - Number(a.id === sharedId) || a.oz - b.oz)
    const thinOn = $('thin').checked
    const cell = Math.max(18, Math.round(scale * sceneFrustum.radius * 2.15))
    const cols = Math.ceil(w / cell) + 1
    const rows = Math.ceil(h / cell) + 1
    const occ = thinOn ? new Uint8Array(cols * rows) : null
    const shown = []
    for (let i = 0; i < camPool.length; i++) {
      const it = camPool[i]
      if (thinOn) {
        const gx = Math.floor(it.ox / cell), gy = Math.floor(it.oy / cell)
        if (gx >= 0 && gx < cols && gy >= 0 && gy < rows) {
          if (occ[gy * cols + gx]) continue
          occ[gy * cols + gx] = 1
        }
      }
      shown.push(it)
    }

    const dirOn = $('direction').checked
    const edgeByColor = new Array(sharedId+1)
    const faceByColor = new Array(sharedId+1)
    const centersPath = new Path2D()

    for (let i = shown.length - 1; i >= 0; i--) {
      const f = shown[i]
      let ep = edgeByColor[f.id], fp = faceByColor[f.id]
      if (!ep) { ep = edgeByColor[f.id] = new Path2D(); fp = faceByColor[f.id] = new Path2D() }
      fp.moveTo(f.x1, f.y1); fp.lineTo(f.x2, f.y2); fp.lineTo(f.x3, f.y3); fp.lineTo(f.x4, f.y4); fp.closePath()
      ep.moveTo(f.ox, f.oy); ep.lineTo(f.x1, f.y1)
      ep.moveTo(f.ox, f.oy); ep.lineTo(f.x2, f.y2)
      ep.moveTo(f.ox, f.oy); ep.lineTo(f.x3, f.y3)
      ep.moveTo(f.ox, f.oy); ep.lineTo(f.x4, f.y4)
      ep.moveTo(f.x1, f.y1); ep.lineTo(f.x2, f.y2); ep.lineTo(f.x3, f.y3); ep.lineTo(f.x4, f.y4); ep.closePath()
      if (dirOn) {
        const mx = (f.x1 + f.x2) * 0.5, my = (f.y1 + f.y2) * 0.5
        ep.moveTo(mx + (f.x1 - mx) * 0.42, my + (f.y1 - my) * 0.42)
        ep.lineTo(mx + (f.x1 - f.x4) * 0.34, my + (f.y1 - f.y4) * 0.34)
        ep.lineTo(mx + (f.x2 - mx) * 0.42, my + (f.y2 - my) * 0.42)
      }
      centersPath.moveTo(f.ox + 2.25, f.oy)
      centersPath.arc(f.ox, f.oy, 2.25, 0, Math.PI * 2)
    }

    for (let id = 0; id <= sharedId; id++) {
      if (!edgeByColor[id]) continue
      const hue = id === sharedId ? (highlight ? orange : '#506680') : palette[id]
      ctx.fillStyle = hue + '33'; ctx.fill(faceByColor[id])
      ctx.strokeStyle = '#ffffffed'; ctx.lineWidth = 3.1; ctx.stroke(edgeByColor[id])
      ctx.strokeStyle = hue; ctx.lineWidth = 1.55; ctx.stroke(edgeByColor[id])
    }
    ctx.fillStyle = '#142b40'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.1
    ctx.fill(centersPath); ctx.stroke(centersPath)

    $('camInfo').textContent = embedded ? shown.length+' of '+camPool.length+' visible cameras shown' : '视野内显示 ' + shown.length + ' / ' + camPool.length + ' 台 · 黑点为相机中心，三角标记为画面上方。'
  }

  for (const id of ['scale', 'thin', 'direction']) {
    $(id).oninput = () => { if (!$('cams').checked) { $('cams').checked = true; groups() } else drawCameras() }
  }
  new ResizeObserver(() => { syncViewportSize(); update() }).observe(canvas)
  $('edl').onchange = paint
  $('detail').onchange = () => { updateEstimate(); update() }
  $('density').onchange = () => {
    $('detail').checked = true
    updateEstimate()
    if (mode==='ref') preset('top')
    else update()
  }
  for (const id of presets) $(id).onclick = () => preset(id)

  function pan(dx, dy) {
    const unit = 2 * d * Math.tan(meta.fov * Math.PI / 360) / camera.zoom / canvas.clientHeight
    center.add(new T.Vector3(-dx * unit, dy * unit, 0).applyQuaternion(camera.quaternion))
  }
  function endDrag() {
    if (!drag) return
    drag = null
    if (moving) { clearTimeout(timer); moving = false; update() }
  }
  canvas.onpointerdown = e => {
    if (mode === 'ref') return
    if (e.button === 1) e.preventDefault()
    drag = {
      id: e.pointerId,
      type: e.pointerType,
      x: e.clientX,
      y: e.clientY,
      pan: e.button === 2 || e.button === 1 || e.buttons === 2 || e.buttons === 4 || e.shiftKey || e.ctrlKey
    }
    try { canvas.setPointerCapture(e.pointerId) } catch {}
  }
  canvas.oncontextmenu = e => e.preventDefault()
  window.addEventListener('pointermove', e => {
    if (!drag) return
    if (drag.type !== 'mouse' && drag.id !== e.pointerId) return
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y
    if (!dx && !dy) return
    if (drag.pan || e.buttons === 2 || e.buttons === 4 || e.shiftKey) pan(dx, dy)
    else { angle -= dx * 0.007; pitch = Math.max(-1.48, Math.min(1.48, pitch + dy * 0.007)) }
    drag.x = e.clientX; drag.y = e.clientY; motion()
  })
  window.addEventListener('pointerup', e => {
    if (drag && (drag.type === 'mouse' || drag.id === e.pointerId)) endDrag()
  })
  window.addEventListener('pointercancel', endDrag)
  window.addEventListener('blur', endDrag)
  canvas.ondblclick = e => {
    if (mode === 'ref') return
    pan(canvas.clientWidth / 2 - e.offsetX, canvas.clientHeight / 2 - e.offsetY)
    d = Math.max(0.085, d * 0.55); motion()
  }
  canvas.onwheel = e => {
    if (mode === 'ref') return
    e.preventDefault()
    const next = Math.max(0.085, Math.min(3, d * Math.exp(Math.max(-0.22, Math.min(0.22, e.deltaY * 0.0015)))))
    pan((canvas.clientWidth / 2 - e.offsetX) * (1 - next / d), (canvas.clientHeight / 2 - e.offsetY) * (1 - next / d))
    d = next; motion()
  }
  window.onkeydown = e => { if (e.code === 'Space' && !e.target.matches('input,select')) { e.preventDefault(); held = true; paint() } }
  window.onkeyup = e => { if (e.code === 'Space') { held = false; paint() } }
  window.onblur = () => { held = false; paint() }

  selectGroups(defaults, false)
  if (embedded) {
    let layerName = 'cloud', showCameras = false, collapsed = false
    function syncLayers() {
      const hasPanel = layerName !== 'cloud' && mode !== 'ref'
      $('toggle').hidden = !hasPanel
      $('panel').hidden = !hasPanel || collapsed
      $('toggle').textContent = collapsed ? 'Show panel' : 'Hide panel'
      $('toggle').setAttribute('aria-expanded', !collapsed)
      $('color').checked = layerName !== 'cloud'
      $('cams').checked = showCameras || layerName === 'cameras'
      $('cameraControls').hidden = !$('cams').checked
      $('cameraOverlay').hidden = layerName === 'cameras'
      $('ctrlShowCameras').checked = showCameras
      $('ctrlHighlightAnchors').checked = highlight
      groups()
    }
    $('toggle').onclick = () => { collapsed = !collapsed; syncLayers() }
    document.addEventListener('pointerdown',()=>notifyStage('interact'))
    document.addEventListener('keydown',e=>{ if (e.key==='Escape') notifyStage('escape') })
    window.studioViewer = {
      settings(s) {
        const changed = $('density').value !== s.density || $('detail').checked !== s.detail || adaptive !== s.adaptive
        adaptive = s.adaptive
        $('density').value = s.density
        $('detail').checked = s.detail
        $('edl').checked = s.edl
        renderer.setClearColor(s.background === 'dark' ? 0x0f172a : 0xffffff, 1)
        pointScale = s.pointSize/1.5
        showCameras = s.showCameras
        highlight = s.highlightAnchors
        $('sharedLegend').hidden = !highlight
        updateEstimate()
        syncLayers()
        if (changed) update()
      },
      layer(value) { layerName = value; collapsed = false; syncLayers() },
      preset(value) { preset(value==='oblique' ? 'tilt' : value); syncLayers() }
    }
    window.addEventListener('pagehide',event=>{
      if (event.persisted) return
      job?.abort(); idleJob?.abort(); clearTimeout(timer); clearTimeout(idleTimer)
      renderer.dispose(); renderer.forceContextLoss()
    })
    notifyStage('ready')
  } else preset('top')
}

function fail(e) {
  $('msg').hidden = false
  $('msg').textContent = embedded ? 'Unable to load the 3D scene. Try another scene or reload.' : e.message
  console.error(e)
}
init().catch(fail)
