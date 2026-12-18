/**
 * Aero3R Project Page — Unified Interactive Shell & Codex Stage API
 * ------------------------------------------------------------------
 * Drives:
 *  - Sticky navigation with scroll-spy & resource link activation
 *  - 02 Overview Video (native 16:9 player + optional chapter pills)
 *  - 04 Unified Interactive 3D Showcase (3D canvas + integrated 3×2 visual scene selector,
 *       fullscreen, collapsible Settings popover, hover orbit previews)
 *  - 05 Qualitative Comparisons (linked image magnifiers)
 *  - 06 Method (stage-by-stage slot + Lightbox zoom)
 */
(function () {
  const cfg = window.AERO3R_CONFIG || {};
  const scenes = cfg.scenes || [];
  const defaults = cfg.studioDefaults || {};
  const $ = (id) => document.getElementById(id);

  const listeners = new Map();
  const adapters = {
    overviewVideo: null,
    studio: null,
    method: null
  };

  const state = {
    studioSceneId: defaults.sceneId || scenes[0]?.id || "residence",
    studioLayer: defaults.layer || "cloud",
    studioPreset: defaults.preset || "oblique",
    studioSettings: {
      pointSize: defaults.settings?.pointSize ?? 1.5,
      background: defaults.settings?.background || "light",
      showCameras: Boolean(defaults.settings?.showCameras),
      highlightAnchors: defaults.settings?.highlightAnchors ?? true
    },
    scenesExpanded: false,
    compareSceneId: cfg.comparisonScenes?.[0]?.id,
    compareLayout: "split",       // 'split' | 'flip'
    compareBaseline: "merg3r",    // right viewport in split mode
    compareFlipMethod: "ours",  // active method in flip mode
    methodStep: null
  };

  function emit(event, payload) {
    const set = listeners.get(event);
    if (set) set.forEach((fn) => { try { fn(payload); } catch (e) { console.error(e); } });
  }

  let selectStudioSceneFn = null;

  window.Aero3RStage = {
    getState: () => ({
      ...state,
      studioSettings: { ...state.studioSettings }
    }),
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    selectStudioScene(sceneId, opts = {}) {
      if (typeof selectStudioSceneFn === "function") selectStudioSceneFn(sceneId, opts);
    },
    mountOverviewVideo(adapter) {
      adapters.overviewVideo = adapter;
      const host = $("overview-video-host");
      if (adapter && typeof adapter.mount === "function" && host) {
        adapter.mount(host, cfg.overviewVideo || {});
      }
    },
    mountStudio(adapter) {
      adapters.studio = adapter;
      const host = $("studio-canvas-host");
      if (host) host.dataset.mounted = "true";
      const scene = scenes.find((s) => s.id === state.studioSceneId);
      if (adapter && typeof adapter.mount === "function") adapter.mount(host);
      if (adapter && typeof adapter.setScene === "function" && scene) adapter.setScene(scene.id, scene);
      if (adapter && typeof adapter.setLayer === "function") adapter.setLayer(state.studioLayer);
      if (adapter && typeof adapter.setCameraPreset === "function") adapter.setCameraPreset(state.studioPreset);
      if (adapter && typeof adapter.setSettings === "function") adapter.setSettings({ ...state.studioSettings });
    },
    registerSetting(spec) {
      const body = $("studioSettingsBody");
      if (!body || !spec || !spec.id) return;
      if (spec.type === "checkbox") {
        const label = document.createElement("label");
        label.className = "setting-toggle";
        label.innerHTML = `<span>${spec.label}</span><input type="checkbox" id="ext_${spec.id}" ${spec.value ? "checked" : ""}>`;
        const input = label.querySelector("input");
        input.addEventListener("change", () => {
          state.studioSettings[spec.id] = input.checked;
          if (typeof spec.onChange === "function") spec.onChange(input.checked);
          emit("studio:settings", { ...state.studioSettings });
        });
        body.appendChild(label);
      } else {
        const label = document.createElement("label");
        label.className = "setting-row";
        label.innerHTML = `<span class="setting-label">${spec.label} <strong class="mono">${spec.value}</strong></span><input type="range" id="ext_${spec.id}" min="${spec.min ?? 0}" max="${spec.max ?? 1}" step="${spec.step ?? 0.05}" value="${spec.value}">`;
        const input = label.querySelector("input");
        const valEl = label.querySelector("strong");
        input.addEventListener("input", () => {
          const v = Number(input.value);
          valEl.textContent = String(v);
          state.studioSettings[spec.id] = v;
          if (typeof spec.onChange === "function") spec.onChange(v);
          emit("studio:settings", { ...state.studioSettings });
        });
        body.appendChild(label);
      }
    },
    mountMethod(adapter) {
      adapters.method = adapter;
      const host = $("method-stage-host");
      if (adapter && typeof adapter.mount === "function" && host) adapter.mount(host);
      if (adapter && typeof adapter.setStep === "function") adapter.setStep(state.methodStep);
    }
  };

  // ---- Shared Visual Scene Card Builder (Single Consistent Language) ----
  function buildSceneCard(s, { active = false, pillText = "Viewing", onClick }) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "scene-card" + (active ? " is-active" : "");
    card.dataset.id = s.id;
    card.setAttribute("aria-pressed", String(active));

    const mediaHtml = s.orbitVideo
      ? `<video src="${s.orbitVideo}" poster="${s.thumb}" muted loop playsinline preload="metadata" aria-hidden="true"></video>`
      : `<img src="${s.thumb}" alt="${s.label} (${s.dataset}) reconstruction" loading="lazy">`;

    const statsText = s.contexts
      ? `${s.images.toLocaleString("en-US")} imgs · ${s.contexts} ctx`
      : `${s.images.toLocaleString("en-US")} imgs`;

    card.innerHTML = `
      <div class="scene-media">
        ${mediaHtml}
        <span class="scene-state-pill">${pillText}</span>
      </div>
      <div class="scene-footer">
        <div><span class="scene-name">${s.label}</span><span class="scene-ds">${s.dataset}</span></div>
        <span class="scene-stats">${statsText}</span>
      </div>
    `;

    const vid = card.querySelector("video");
    if (vid) {
      card.addEventListener("mouseenter", () => { vid.play().catch(() => {}); });
      card.addEventListener("mouseleave", () => { vid.pause(); try { vid.currentTime = 0; } catch (_) {} });
    }
    card.addEventListener("click", () => onClick(s));
    return card;
  }

  // ---- 01 Header Links & Sticky Nav ----
  function initHeaderAndNav() {
    const links = cfg.links || {};
    const activate = (id, url) => {
      const el = $(id);
      if (!el || !url) return;
      el.href = url;
      el.target = "_blank";
      el.rel = "noopener";
      el.classList.remove("is-disabled");
      el.removeAttribute("aria-disabled");
      el.removeAttribute("tabindex");
      el.querySelector(".soon")?.remove();
    };
    activate("linkPaper", links.paper);
    activate("linkArxiv", links.arxiv);
    if (links.code && $("linkCode")) $("linkCode").href = links.code;

    const nav = $("secnav");
    const hero = $("top");
    const navLinks = Array.from(document.querySelectorAll("#secnavLinks a"));
    const targets = navLinks.map((a) => document.querySelector(a.getAttribute("href"))).filter(Boolean);

    if (nav && hero && "IntersectionObserver" in window) {
      new IntersectionObserver(([entry]) => {
        nav.classList.toggle("is-visible", !entry.isIntersecting);
      }, { threshold: 0.05 }).observe(hero);

      const spy = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const href = "#" + entry.target.id;
          navLinks.forEach((a) => a.classList.toggle("is-active", a.getAttribute("href") === href));
        });
      }, { rootMargin: "-30% 0px -60% 0px" });
      targets.forEach((el) => spy.observe(el));
    }
  }

  // ---- 02 Overview Video ----
  function initOverviewVideo() {
    const vcfg = cfg.overviewVideo || {};
    const host = $("overview-video-host");
    const chWrap = $("overviewChapters");
    if (!host) return;

    if (vcfg.poster && $("overviewPosterImg")) $("overviewPosterImg").src = vcfg.poster;

    if (vcfg.src) {
      host.innerHTML = `<video id="overviewVideoEl" controls playsinline preload="metadata" poster="${vcfg.poster || ""}"><source src="${vcfg.src}" type="video/mp4"></video>`;
      const vid = $("overviewVideoEl");
      const chapters = Array.isArray(vcfg.chapters) ? vcfg.chapters : [];
      if (chapters.length && chWrap) {
        chWrap.hidden = false;
        const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
        chapters.forEach((ch, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "chapter-btn" + (idx === 0 ? " is-active" : "");
          btn.innerHTML = `<span class="ch-time">${fmt(ch.time)}</span><span>${ch.label}</span>`;
          btn.addEventListener("click", () => {
            vid.currentTime = ch.time;
            vid.play().catch(() => {});
          });
          chWrap.appendChild(btn);
        });
        vid.addEventListener("timeupdate", () => {
          let activeIdx = 0;
          chapters.forEach((c, i) => { if (vid.currentTime >= c.time - 0.3) activeIdx = i; });
          chWrap.querySelectorAll(".chapter-btn").forEach((b, i) => b.classList.toggle("is-active", i === activeIdx));
        });
      }
    }
  }

  // ---- 04 Unified Interactive 3D Showcase ----
  function initShowcase() {
    const grid = $("sceneGrid");
    const expandBtn = $("sceneExpandBtn");
    const studioFrame = $("studioFrame");

    function updateActiveCardHighlight(sceneId) {
      grid?.querySelectorAll(".scene-card").forEach((el) => {
        const active = el.dataset.id === sceneId;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-pressed", String(active));
      });
    }

    selectStudioSceneFn = function (sceneId, { ensureVisible = false } = {}) {
      const scene = scenes.find((s) => s.id === sceneId) || scenes[0];
      if (!scene) return;
      state.studioSceneId = scene.id;

      $("studioSceneName").textContent = scene.label;
      $("studioSceneDataset").textContent = scene.dataset;
      $("studioSceneStats").textContent = `${scene.images.toLocaleString("en-US")} images · ${scene.contexts} contexts · R = ${scene.radiusM} m`;

      const fb = $("studioFallbackImg");
      if (fb) {
        fb.src = scene.thumb;
        fb.alt = `${scene.label} UAV 3D reconstruction preview`;
      }
      updateActiveCardHighlight(scene.id);

      if (adapters.studio && typeof adapters.studio.setScene === "function") {
        adapters.studio.setScene(scene.id, scene);
      }
      emit("studio:scene", scene);

      // Gently bring the canvas into view only if user clicked a card far down the expanded grid
      if (ensureVisible && studioFrame) {
        const rect = studioFrame.getBoundingClientRect();
        if (rect.top < 40 || rect.bottom < 200) {
          studioFrame.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }
    };

    function renderSceneGrid() {
      if (!grid) return;
      grid.innerHTML = "";
      scenes.forEach((s) => {
        const card = buildSceneCard(s, {
          active: s.id === state.studioSceneId,
          pillText: s.interactive ? "3D" : "Preview",
          onClick: (item) => selectStudioSceneFn(item.id, { ensureVisible: true })
        });
        const note = document.createElement('div')
        note.className = 'scene-cost'
        const base = s.defaultCost
        note.textContent = base ? 'Default · '+(base.bytes/1e6).toFixed(1)+' MB · '+(base.points/1e6).toFixed(2)+'M points'
          : s.interactive ? 'Data Saver' : 'Image only'
        card.append(note)
        grid.append(card)
      });
      updateSceneVisibility();
    }

    function updateSceneVisibility() {
      if (!grid) return;
      Array.from(grid.children).forEach((card, index) => {
        card.hidden = !state.scenesExpanded && index >= 6;
      });
    }

    expandBtn?.addEventListener("click", () => {
      state.scenesExpanded = !state.scenesExpanded;
      expandBtn.setAttribute("aria-expanded", String(state.scenesExpanded));
      expandBtn.querySelector("span").textContent = state.scenesExpanded
        ? "Show fewer scenes"
        : `Show all ${scenes.length} benchmark scenes`;
      updateSceneVisibility();
    });

    // Layer tabs
    document.querySelectorAll("#studioLayerTabs button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const layer = btn.dataset.layer;
        state.studioLayer = layer;
        document.querySelectorAll("#studioLayerTabs button").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-selected", String(active));
        });
        const showLegend = layer === "contexts" || layer === "cameras";
        $("studioLegend").hidden = !showLegend;
        $("studioHint").textContent = layer === "contexts"
          ? "Point colors follow inferred source images"
          : "Drag to orbit · Scroll to zoom · Right-drag to pan";
        if (adapters.studio && typeof adapters.studio.setLayer === "function") {
          adapters.studio.setLayer(layer);
        }
        emit("studio:layer", layer);
      });
    });

    // Camera presets
    document.querySelectorAll(".studio-tools .seg-control button[data-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.preset;
        state.studioPreset = preset;
        document.querySelectorAll(".studio-tools .seg-control button[data-preset]").forEach((b) => {
          b.classList.toggle("is-active", preset === "reset" ? b.dataset.preset === "top" : b === btn);
        });
        if (adapters.studio && typeof adapters.studio.setCameraPreset === "function") {
          adapters.studio.setCameraPreset(preset);
        }
        emit("studio:preset", preset);
      });
    });

    // Collapsible Settings Popover
    const settingsBtn = $("studioSettingsBtn");
    const settingsPanel = $("studioSettingsPanel");
    const settingsClose = $("studioSettingsClose");
    const toggleSettings = (open) => {
      const next = typeof open === "boolean" ? open : settingsPanel.hidden;
      settingsPanel.hidden = !next;
      settingsBtn?.setAttribute("aria-expanded", String(next));
    };
    settingsBtn?.addEventListener("click", (e) => { e.stopPropagation(); toggleSettings(); });
    settingsClose?.addEventListener("click", () => toggleSettings(false));
    document.addEventListener("click", (e) => {
      if (!settingsPanel || settingsPanel.hidden) return;
      if (!settingsPanel.contains(e.target) && e.target !== settingsBtn) toggleSettings(false);
    });

    const emitSettings = () => {
      if (adapters.studio && typeof adapters.studio.setSettings === "function") {
        adapters.studio.setSettings({ ...state.studioSettings });
      }
      emit("studio:settings", { ...state.studioSettings });
    };

    $("ctrlPointSize")?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      state.studioSettings.pointSize = v;
      $("valPointSize").textContent = v.toFixed(1);
      emitSettings();
    });
    document.querySelectorAll("#ctrlBackground button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bg = btn.dataset.bg;
        state.studioSettings.background = bg;
        document.querySelectorAll("#ctrlBackground button").forEach((b) => b.classList.toggle("is-active", b === btn));
        if (studioFrame) studioFrame.dataset.bg = bg;
        emitSettings();
      });
    });
    window.Aero3RStage.setOverlays = (showCameras, highlightAnchors) => {
      state.studioSettings.showCameras = showCameras;
      state.studioSettings.highlightAnchors = highlightAnchors;
      emitSettings();
    };

    // Fullscreen Button (Native Fullscreen API + CSS fallback)
    const fsBtn = $("studioFullscreenBtn");
    const syncFsIcons = (isFs) => {
      if (!fsBtn) return;
      fsBtn.classList.toggle("is-active", isFs);
      fsBtn.querySelector(".icon-expand").hidden = isFs;
      fsBtn.querySelector(".icon-compress").hidden = !isFs;
      emit("studio:fullscreen", isFs);
    };
    fsBtn?.addEventListener("click", async () => {
      if (!studioFrame) return;
      if (document.fullscreenElement === studioFrame) {
        await document.exitFullscreen?.();
      } else if (studioFrame.classList.contains("is-fullscreen")) {
        studioFrame.classList.remove("is-fullscreen");
        syncFsIcons(false);
      } else if (studioFrame.requestFullscreen) {
        try {
          await studioFrame.requestFullscreen();
        } catch (_) {
          studioFrame.classList.add("is-fullscreen");
          syncFsIcons(true);
        }
      } else {
        studioFrame.classList.add("is-fullscreen");
        syncFsIcons(true);
      }
    });
    document.addEventListener("fullscreenchange", () => {
      syncFsIcons(document.fullscreenElement === studioFrame);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && studioFrame?.classList.contains("is-fullscreen")) {
        studioFrame.classList.remove("is-fullscreen");
        syncFsIcons(false);
      }
    });

    window.Aero3RStage.setAvailableScenes = (ids, costs = {}) => {
      for (const s of scenes) {
        s.interactive = ids.includes(s.id)
        s.defaultCost = s.interactive && costs[s.id]?.base
      }
      renderSceneGrid()
    }
    renderSceneGrid();
    selectStudioSceneFn(state.studioSceneId);
  }

  // ---- 05 Linked magnifiers over the registered paper renders ----
  function initComparisons() {
    const grid = $("compGrid");
    const section = $("comparisons");
    const choices = cfg.comparisonScenes.map(c => ({...scenes.find(s => s.id === c.id), ...c}));
    const labels = {ours:"Aero3R (Ours)", merg3r:"MERG3R", omega:"Direct VGGT-Ω", gt:"LiDAR GT"};
    let zoom = 3, x = choices[0].focus[0], y = choices[0].focus[1], visible = true;
    let mounted = false, rafId = 0;
    const clamp = n => Math.max(0, Math.min(1, n));

    function flushPaint() {
      rafId = 0;
      if ($("compZoom").textContent !== zoom + "×") $("compZoom").textContent = zoom + "×";
      $("compLess").disabled = zoom <= 1.5;
      $("compMore").disabled = zoom >= 6;
      grid.style.setProperty("--mx", x);
      grid.style.setProperty("--my", y);
      grid.style.setProperty("--lens-x", x*100+"%");
      grid.style.setProperty("--lens-y", y*100+"%");
      grid.style.setProperty("--mag", zoom);
      grid.classList.toggle("show-lenses", visible);
    }
    function schedulePaint() {
      if (!rafId) rafId = requestAnimationFrame(flushPaint);
    }

    const panes = Array.from(grid.querySelectorAll(".comp-pane"), pane => {
      const view = pane.querySelector(".comp-view");
      const lens = view.querySelector(".comp-lens");
      let cachedRect = null;
      const updateRect = () => { cachedRect = view.getBoundingClientRect(); };
      function move(e, refreshRect = false) {
        if (refreshRect || !cachedRect || !cachedRect.width) updateRect();
        x = clamp((e.clientX - cachedRect.left) / cachedRect.width);
        y = clamp((e.clientY - cachedRect.top) / cachedRect.height);
        visible = true;
        schedulePaint();
      }
      view.onpointerdown = e => {
        if (e.pointerType !== "mouse") view.setPointerCapture(e.pointerId);
        move(e, true);
      };
      view.onpointermove = e => move(e, false);
      view.onpointerenter = e => { if (e.pointerType === "mouse") move(e, true); };
      view.onpointerleave = e => {
        cachedRect = null;
        if (e.pointerType === "mouse") { visible = false; schedulePaint(); }
      };
      view.onpointercancel = () => { cachedRect = null; visible = false; schedulePaint(); };
      view.addEventListener("wheel", e => {
        if (e.ctrlKey || !e.deltaY) return;
        const next = zoom - Math.sign(e.deltaY) * 0.5;
        if (next < 1.5 || next > 6) return;
        e.preventDefault();
        zoom = next;
        move(e, false);
      }, {passive:false});
      view.onkeydown = e => {
        const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
        if (delta) {
          e.preventDefault();
          x = clamp(x + delta[0] * .025);
          y = clamp(y + delta[1] * .025);
          visible = true;
        } else if (e.key === "Escape") visible = false;
        else return;
        schedulePaint();
      };
      window.addEventListener("resize", () => { cachedRect = null; }, { passive: true });
      return {pane, view, lens};
    });

    for (const [id, delta] of [["compLess",-.5],["compMore",.5]]) {
      $(id).onclick = () => { zoom = Math.max(1.5, Math.min(6, zoom + delta)); visible = true; flushPaint(); };
    }

    // Bounded LRU off-main-thread decode cache (caps decoded 14MP RGBA bitmaps in RAM)
    const MAX_CACHE = 8;
    const imgCache = new Map();
    const imgReady = new Set();
    const mediaBase = cfg.mediaBase || "";
    const imgSrc = (sceneId, key) => mediaBase + "assets/comparisons/" + sceneId + "_" + key + ".avif";
    function touchCache(src) {
      if (!imgCache.has(src)) return;
      const val = imgCache.get(src);
      imgCache.delete(src);
      imgCache.set(src, val);
    }
    function evictIfNeeded(keepSet) {
      while (imgCache.size > MAX_CACHE) {
        let evicted = false;
        for (const k of imgCache.keys()) {
          if (keepSet && keepSet.has(k)) continue;
          imgCache.delete(k);
          imgReady.delete(k);
          evicted = true;
          break;
        }
        if (!evicted) break;
      }
    }
    function preload(src, keepSet) {
      if (imgCache.has(src)) {
        touchCache(src);
        return imgCache.get(src);
      }
      const im = new Image();
      im.decoding = "async";
      im.src = src;
      const p = (typeof im.decode === "function"
        ? im.decode().catch(() => {})
        : new Promise(res => { im.onload = im.onerror = res; })
      ).then(() => {
        if (imgCache.has(src)) imgReady.add(src);
        return im;
      });
      imgCache.set(src, p);
      evictIfNeeded(keepSet);
      return p;
    }

    // Debounced hover-intent prefetch (prevents 20 parallel 14MP decodes when sweeping mouse)
    let hoverTimer = 0;
    function schedulePrefetch(fn) {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => { if (mounted) fn(); }, 120);
    }
    function cancelPrefetch() { clearTimeout(hoverTimer); }

    function buttons(id, items, selected, choose, onHover) {
      $(id).replaceChildren(...items.map(([key, text, disabled, reason]) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = text;
        btn.disabled = !!disabled;
        if (disabled && reason) btn.title = reason;
        btn.classList.toggle("is-active", key === selected);
        btn.setAttribute("aria-pressed", String(key === selected));
        if (!disabled && onHover) {
          btn.onpointerenter = () => schedulePrefetch(() => onHover(key));
          btn.onpointerleave = cancelPrefetch;
          btn.onfocus = () => schedulePrefetch(() => onHover(key));
        }
        btn.onclick = () => {
          cancelPrefetch();
          if (key === selected) return;
          choose(key);
          mounted = true;
          render();
          $(id).querySelector(".is-active")?.focus({preventScroll:true});
        };
        return btn;
      }));
    }

    // Build single-row 13-scene selector once (no DOM teardown on click) + hover-intent prefetch
    const sceneBtnMap = new Map();
    (function buildSceneStrip() {
      const strip = $("compSceneCards");
      const seg = document.createElement("div");
      seg.className = "seg-control comp-scene-seg";
      seg.replaceChildren(...choices.map(c => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = c.label;
        const warmPair = () => {
          const activeKey = state.compareLayout === "split" ? state.compareBaseline : state.compareFlipMethod;
          const k2 = (activeKey === "omega" && !c.direct) || (activeKey === "gt" && c.gt === false) ? "merg3r" : activeKey;
          preload(imgSrc(c.id, "ours")).then(() => preload(imgSrc(c.id, k2)));
        };
        btn.onpointerenter = () => schedulePrefetch(warmPair);
        btn.onpointerleave = cancelPrefetch;
        btn.onfocus = () => schedulePrefetch(warmPair);
        btn.onclick = () => {
          cancelPrefetch();
          if (c.id === state.compareSceneId && mounted) return;
          state.compareSceneId = c.id;
          visible = true;
          mounted = true;
          render();
        };
        sceneBtnMap.set(c.id, btn);
        return btn;
      }));
      strip.replaceChildren(seg);
    })();

    let lastScene, renderSeq = 0;
    function render() {
      const seq = ++renderSeq;
      const scene = choices.find(s => s.id === state.compareSceneId) || choices[0];
      const split = state.compareLayout === "split";
      const hasGt = scene.gt !== false;
      const sceneLabels = { ...labels, gt: scene.gtLabel || labels.gt };
      if (!scene.direct && state.compareBaseline === "omega") state.compareBaseline = "merg3r";
      if (!scene.direct && state.compareFlipMethod === "omega") state.compareFlipMethod = "ours";
      if (!hasGt && state.compareBaseline === "gt") state.compareBaseline = "merg3r";
      if (!hasGt && state.compareFlipMethod === "gt") state.compareFlipMethod = "ours";
      buttons("compLayoutTabs", [["split","Side-by-Side"],["flip","In-Place Flip"]], state.compareLayout,
        key => { state.compareLayout = key; state.compareFlipMethod = "ours"; });
      $("compMethodLabel").textContent = split ? "Compare with" : "Inspect";
      const methods = Object.entries(sceneLabels).filter(([key]) => !split || key !== "ours");
      buttons("compBaselineTabs", methods.map(([k, v]) => {
        if (k === "omega" && !scene.direct) {
          return [k, v + " (OOM)", true, "Out of GPU memory in the full-scene experiment"];
        }
        if (k === "gt" && !hasGt) {
          return [k, v + " (N/A)", true, "UrbanScene3D provides no registered LiDAR ground truth"];
        }
        return [k, v, false, ""];
      }), split ? state.compareBaseline : state.compareFlipMethod,
        key => { if (split) state.compareBaseline = key; else state.compareFlipMethod = key; },
        key => preload(imgSrc(scene.id, key)));
      for (const [id, btn] of sceneBtnMap) {
        const active = id === scene.id;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      }
      grid.classList.toggle("is-flip", !split);
      $("compSceneInfo").textContent = scene.dataset+" · "+scene.label+" · "+scene.images.toLocaleString("en-US")+" images · "+scene.contexts+" contexts";

      const targets = [];
      panes.forEach(({pane, view, lens}, i) => {
        pane.hidden = !split && i === 1;
        if (pane.hidden) return;
        const key = split ? (i ? state.compareBaseline : "ours") : state.compareFlipMethod;
        const src = imgSrc(scene.id, key);
        pane.querySelector("strong").textContent = sceneLabels[key];
        targets.push({ pane, view, lens, src, alt: scene.label + " · " + sceneLabels[key] + " top view" });
      });

      // Defer downloading 14MP AVIFs until #comparisons is near the viewport
      if (!mounted) {
        flushPaint();
        return;
      }

      const activeSet = new Set(targets.map(t => t.src));
      const sceneChanged = lastScene !== scene;
      const commit = () => {
        if (renderSeq !== seq) return;
        for (const { pane, view, lens, src, alt } of targets) {
          const image = view.querySelector("img");
          const lensImg = lens.querySelector("img");
          image.alt = alt;
          if (image.getAttribute("src") !== src) {
            image.src = src;
            lensImg.src = src;
          }
          pane.classList.remove("is-loading");
        }
        if (sceneChanged) [x, y] = scene.focus;
        lastScene = scene;
        flushPaint();
        emit("comparison:change", window.Aero3RStage.getState());
        // Serially warm remaining methods of THIS scene only (never decode multiple 14MP AVIFs in parallel)
        const siblingKeys = ["ours", "merg3r", ...(scene.direct ? ["omega"] : []), ...(hasGt ? ["gt"] : [])];
        const toWarm = siblingKeys.map(k => imgSrc(scene.id, k)).filter(s => !imgReady.has(s));
        const warmNext = () => {
          if (renderSeq !== seq || !toWarm.length) return;
          preload(toWarm.shift(), activeSet).then(() => {
            if (renderSeq === seq && toWarm.length) {
              if (typeof requestIdleCallback === "function") requestIdleCallback(warmNext, { timeout: 1200 });
              else setTimeout(warmNext, 250);
            }
          });
        };
        if (toWarm.length) {
          if (typeof requestIdleCallback === "function") requestIdleCallback(warmNext, { timeout: 1000 });
          else setTimeout(warmNext, 300);
        }
      };

      if (targets.every(t => imgReady.has(t.src))) {
        commit();
      } else {
        const timer = setTimeout(() => {
          if (renderSeq === seq) targets.forEach(t => t.pane.classList.add("is-loading"));
        }, 90);
        Promise.all(targets.map(t => preload(t.src, activeSet))).then(() => {
          clearTimeout(timer);
          commit();
        });
      }
    }

    // Render lightweight controls immediately; load 14MP comparison images only when scrolled near
    render();
    const activate = () => {
      if (mounted) return;
      mounted = true;
      render();
    };
    if (location.hash === "#comparisons" || !("IntersectionObserver" in window) || !section) {
      activate();
    } else {
      const io = new IntersectionObserver((entries) => {
        if (!entries.some(e => e.isIntersecting)) return;
        io.disconnect();
        activate();
      }, { rootMargin: "500px 0px" });
      if (document.documentElement.dataset.resetScroll) {
        window.addEventListener("pageshow", () => io.observe(section), { once: true });
      } else {
        io.observe(section);
      }
    }
  }

  // ---- 06 Method & Lightbox ----
  function initMethodAndExtras() {
    const fwImg = $("frameworkImg");
    if (fwImg && fwImg.dataset.src) {
      fwImg.src = (cfg.mediaBase || "") + fwImg.dataset.src;
    }
    const diagram = $("frameworkZoomBtn");
    const stepBtns = Array.from(document.querySelectorAll("#methodSteps .mstep"));
    const applyDiagramFocus = (step) => {
      if (!diagram) return;
      if (step === null) delete diagram.dataset.focus;
      else diagram.dataset.focus = String(step);
    };
    const setLockedStep = (step) => {
      state.methodStep = step;
      applyDiagramFocus(step);
      stepBtns.forEach((b) => {
        const active = step !== null && Number(b.dataset.step) === step;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      if (adapters.method && typeof adapters.method.setStep === "function") {
        adapters.method.setStep(step);
      }
      emit("method:step", step);
    };

    stepBtns.forEach((btn) => {
      const id = Number(btn.dataset.step);
      btn.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "mouse") applyDiagramFocus(id);
      });
      btn.addEventListener("focus", () => applyDiagramFocus(id));
      btn.addEventListener("blur", () => applyDiagramFocus(state.methodStep));
      btn.addEventListener("click", () => {
        setLockedStep(state.methodStep === id ? null : id);
      });
    });
    $("methodSteps")?.addEventListener("pointerleave", () => {
      applyDiagramFocus(state.methodStep);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.methodStep !== null && $("lightbox")?.hidden) {
        setLockedStep(null);
      }
    });

    // Framework Lightbox
    const box = $("lightbox"), img = $("lightboxImg"), trigger = $("frameworkZoomBtn");
    const openLightbox = () => {
      const src = trigger?.querySelector("img")?.src;
      if (!src || !box) return;
      img.src = src;
      img.alt = trigger.querySelector("img").alt;
      box.hidden = false;
      document.body.style.overflow = "hidden";
    };
    const closeLightbox = () => {
      if (!box) return;
      box.hidden = true;
      document.body.style.overflow = "";
    };
    trigger?.addEventListener("click", openLightbox);
    trigger?.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openLightbox(); } });
    $("lightboxClose")?.addEventListener("click", closeLightbox);
    box?.addEventListener("click", (e) => { if (e.target === box) closeLightbox(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && box && !box.hidden) closeLightbox(); });

    // BibTeX Copy
    const copyBtn = $("copyBibtex");
    copyBtn?.addEventListener("click", async () => {
      const text = $("bibtexCode")?.textContent || "";
      try {
        await navigator.clipboard.writeText(text);
      } catch (_) {
        const ta = document.createElement("textarea");
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      copyBtn.classList.add("is-copied");
      const label = copyBtn.querySelector("span");
      if (label) label.textContent = "Copied ✓";
      setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        if (label) label.textContent = "Copy BibTeX";
      }, 1800);
    });
  }

  initHeaderAndNav();
  initOverviewVideo();
  initShowcase();
  initComparisons();
  initMethodAndExtras();
})();
