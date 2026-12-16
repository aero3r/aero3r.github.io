// One isolated renderer per active scene. Removing the frame releases the
// previous WebGL context, pending range requests and in-memory tile cache.
(() => {
  const stage = window.Aero3RStage
  const $ = id => document.getElementById(id)
  let costs = {}, tipSeen = false
  const density = $('studioDensity')
  const levels = {base:'Data Saver', 12:'Light · 1/12', 6:'Standard · 1/6', 4:'Fine · 1/4'}
  const mb = bytes => (bytes/1e6).toFixed(1)+' MB'
  function showCost() {
    const options = costs[current]
    const estimate = options?.[density.value]
    for (const item of density.options) {
      const cost = options?.[item.value]
      item.textContent = levels[item.value] + (cost ? ' · '+mb(cost.bytes) : '')
    }
    if (!estimate) return
    const seconds = (estimate.bytes * 8 / 50e6).toFixed(1)
    $('studioEstimate').textContent = (estimate.points/1e6).toFixed(2)+'M points · '+mb(estimate.points*12)+' of vertex data. Total memory use is higher. Download takes about '+seconds+' s at 50 Mbps.'
  }
  $('studioSettingsBtn').addEventListener('click',()=>{
    tipSeen = true
    $('qualityTip').hidden = true
  })
  let host, frame, current, catalog, visible = false, layer, preset, settings
  const controls = document.querySelectorAll('#studioLayerTabs button, .studio-tools [data-preset], #studioSettingsBtn')
  function send(action, value) {
    frame?.contentWindow?.studioViewer?.[action](value)
  }
  function applySettings() {
    send('settings', {...settings, density:density.value === 'base' ? '12' : density.value,
      detail:density.value !== 'base', adaptive:$('studioDetail').checked, edl:$('studioEDL').checked})
  }
  function legend() {
    $('qualityTip').hidden = tipSeen || !frame || layer !== 'cloud'
    $('studioLegend').hidden = !frame || layer === 'cloud' || !settings?.highlightAnchors
    $('studioHint').textContent = !frame ? 'Still preview' :
      layer === 'cloud' ? 'Drag to orbit · Scroll to zoom · Right-drag to pan' :
      'Point colors follow inferred source images'
  }
  function display() {
    if (!catalog || !current) return
    const interactive = Object.hasOwn(catalog,current)
    for (const button of controls) button.disabled = !interactive
    if (!interactive) $('studioSettingsClose').click()
    $('studioEstimate').textContent = ''
    showCost()
    host.dataset.mounted = 'false'
    $('studioSlotNote').textContent = interactive ? 'Loading point cloud…' : 'Still preview · Choose a 3D scene to explore'
    if (visible && interactive) {
      frame = document.createElement('iframe')
      frame.title = 'Interactive reconstruction of ' + $('studioSceneName').textContent
      frame.src = 'studio.html?scene='+encodeURIComponent(current)
      host.append(frame)
      host.dataset.mounted = 'true'
    }
    legend()
  }
  window.addEventListener('message', e => {
    if (!frame || e.origin !== location.origin || e.source !== frame.contentWindow) return
    if (e.data?.event === 'ready') {
      const sidebar = frame.contentDocument
      const cameras = sidebar.getElementById('ctrlShowCameras')
      const anchors = sidebar.getElementById('ctrlHighlightAnchors')
      cameras.onchange = anchors.onchange = () => stage.setOverlays(cameras.checked, anchors.checked)
      applySettings()
      send('layer',layer)
      send('preset',preset)
    } else if (e.data?.event === 'estimate') {
      if (!costs[current]) $('studioEstimate').textContent = e.data.text
    } else if (e.data?.event === 'interact') {
      $('studioSettingsClose').click()
    } else if (e.data?.event === 'escape' && $('studioFrame').classList.contains('is-fullscreen')) {
      $('studioFullscreenBtn').click()
    }
  })
  for (const id of ['studioDensity','studioDetail','studioEDL']) {
    $(id).onchange = () => {
      if (id !== 'studioEDL') showCost()
      applySettings()
    }
  }
  stage.mountStudio({
    mount(el) {
      host = el
      host.dataset.mounted = 'false'
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(e=>e.isIntersecting)) return
        visible = true
        observer.disconnect()
        display()
      })
      // A restored scroll position can briefly expose the viewer during reload.
      if (document.documentElement.dataset.resetScroll) {
        window.addEventListener('pageshow', () => observer.observe(host), {once: true})
      } else {
        observer.observe(host)
      }
    },
    setScene(id) {
      if (current === id) return
      frame?.remove()
      frame = null
      current = id
      density.value = 'base'
      display()
    },
    setLayer(value) {
      layer = value
      send('layer',layer)
      legend()
    },
    setCameraPreset(value) {
      preset = value === 'reset' ? 'top' : value
      send('preset',preset)
      legend()
    },
    setSettings(value) {
      settings = value
      applySettings()
      legend()
    }
  })
  const read = url => fetch(url,{cache:'no-store'}).then(r=>r.ok ? r.json() : {}).catch(()=>({}))
  Promise.all([read('scenes.json'), read('studio-costs.json')]).then(([data, info])=>{
    costs = info
    catalog = data
    stage.setAvailableScenes(Object.keys(data), costs)
    const requested = new URLSearchParams(location.search).get('scene')
    if (requested && requested !== current && window.AERO3R_CONFIG.scenes.some(s=>s.id===requested)) {
      stage.selectStudioScene(requested)
    } else display()
  })
})()
