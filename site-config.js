/**
 * Aero3R Project Page — Centralized Configuration
 * ------------------------------------------------
 * 1. Fill `links.paper` / `links.arxiv` once public URLs are live — the header
 *    buttons automatically upgrade from "Soon" to active links.
 * 2. Codex can drop in videos and 3D assets declaratively below, or register live
 *    renderers through `window.Aero3RStage` (see CODEX_INTEGRATION.md).
 */
window.AERO3R_CONFIG = {
  // Large images (43 comparison AVIFs + 400-DPI lossless framework diagram) stream from R2 in production,
  // and from local disk when previewing on localhost / 127.0.0.1.
  mediaBase: (location.hostname === "127.0.0.1" || location.hostname === "localhost")
    ? ""
    : "https://pub-81808b946b724865bc2e3e488f8bcb20.r2.dev/",

  links: {
    paper: "https://arxiv.org/pdf/2612.28162",
    arxiv: "https://arxiv.org/abs/2612.28162",
    code: "https://github.com/awwwja/Aero3R"
  },

  /**
   * 02 — Overview Video
   * Set `src` (e.g. "assets/video/overview.mp4") to mount the native 16:9 player.
   */
  overviewVideo: {
    src: "https://pub-81808b946b724865bc2e3e488f8bcb20.r2.dev/video/overview_1080p60.mp4",
    poster: "assets/img/video-poster.webp",
    chapters: []
  },

  /**
   * 04 — Unified 13-Scene Registry for the Interactive 3D Showcase
   * - The first six scenes stay visible when the selector is collapsed.
   * - Populate `orbitVideo` (MP4/WebM) for hover-to-play turntable previews on each card.
   * - Populate `studioAsset` (optional path) for on-demand 3D loading in the viewer.
   */
  scenes: [
    { id: "hav",        label: "HAV",        dataset: "GauUscene",    images: 424,  contexts: 10, radiusM: 144.8, thumb: "assets/thumbs/hav.jpg",        orbitVideo: "", studioAsset: "" },
    { id: "lfls",       label: "LFLS",       dataset: "GauUscene",    images: 1106, contexts: 31, radiusM: 144.7, thumb: "assets/thumbs/lfls.jpg",       orbitVideo: "", studioAsset: "" },
    { id: "sztu",       label: "SZTU",       dataset: "GauUscene",    images: 1500, contexts: 41, radiusM: 136.6, thumb: "assets/thumbs/sztu.jpg",       orbitVideo: "", studioAsset: "" },
    { id: "sziit",      label: "SZIIT",      dataset: "GauUscene",    images: 1215, contexts: 33, radiusM: 119.2, thumb: "assets/thumbs/sziit.jpg",      orbitVideo: "", studioAsset: "" },
    { id: "cuhk_lower", label: "CUHK-Lower", dataset: "GauUscene",    images: 670,  contexts: 20, radiusM: 145.1, thumb: "assets/thumbs/cuhk_lower.jpg", orbitVideo: "", studioAsset: "" },
    { id: "cuhk_upper", label: "CUHK-Upper", dataset: "GauUscene",    images: 715,  contexts: 21, radiusM: 124.2, thumb: "assets/thumbs/cuhk_upper.jpg", orbitVideo: "", studioAsset: "" },
    { id: "smbu",       label: "SMBU",       dataset: "GauUscene",    images: 563,  contexts: 17, radiusM: 155.7, thumb: "assets/thumbs/smbu.jpg",       orbitVideo: "", studioAsset: "" },
    { id: "campus",     label: "Campus",     dataset: "UrbanScene3D", images: 5871, contexts: 86, radiusM: 63.0,  thumb: "assets/thumbs/campus.jpg",     orbitVideo: "", studioAsset: "" },
    { id: "residence",  label: "Residence",  dataset: "UrbanScene3D", images: 2582, contexts: 54, radiusM: 24.9,  thumb: "assets/thumbs/residence.jpg",  orbitVideo: "", studioAsset: "" },
    { id: "sciart",     label: "SciArt",     dataset: "UrbanScene3D", images: 3019, contexts: 58, radiusM: 21.0,  thumb: "assets/thumbs/sciart.jpg",     orbitVideo: "", studioAsset: "" },
    { id: "usegeo1",    label: "Set-1",      dataset: "UseGeo",       images: 224,  contexts: 6,  radiusM: 80.2,  thumb: "assets/thumbs/usegeo1.jpg",    orbitVideo: "", studioAsset: "" },
    { id: "usegeo2",    label: "Set-2",      dataset: "UseGeo",       images: 327,  contexts: 9,  radiusM: 90.4,  thumb: "assets/thumbs/usegeo2.jpg",    orbitVideo: "", studioAsset: "" },
    { id: "usegeo3",    label: "Set-3",      dataset: "UseGeo",       images: 277,  contexts: 8,  radiusM: 104.5, thumb: "assets/thumbs/usegeo3.jpg",    orbitVideo: "", studioAsset: "" }
  ],

  /**
   * 04 — Default 3D Showcase Scene & Settings
   */
  studioDefaults: {
    sceneId: "hav",
    layer: "cloud",          // 'cloud' | 'contexts' | 'cameras'
    preset: "top",       // 'top' | 'oblique' | 'reset'
    settings: {
      pointSize: 1.5,
      background: "light",   // 'light' | 'dark'
      showCameras: false,
      highlightAnchors: true
    }
  },

  /**
   * 05 — Registered top-down point-cloud comparison panels across all 13 benchmark scenes.
   * Rendered at 4400×3200 near-lossless AVIF (YUV 4:4:4) in each scene's Aero3R-locked GT frame.
   * Focus coordinates are [x, y] fractions of the uncropped image.
   */
  comparisonScenes: [
    { id: "hav",        focus: [0.73, 0.36], direct: true,  gt: true,  gtLabel: "LiDAR GT" },
    { id: "lfls",       focus: [0.55, 0.48], direct: false, gt: true,  gtLabel: "LiDAR GT" },
    { id: "sztu",       focus: [0.35, 0.47], direct: false, gt: true,  gtLabel: "LiDAR GT" },
    { id: "sziit",      focus: [0.63, 0.50], direct: false, gt: true,  gtLabel: "LiDAR GT" },
    { id: "cuhk_lower", focus: [0.50, 0.48], direct: true,  gt: true,  gtLabel: "LiDAR GT" },
    { id: "cuhk_upper", focus: [0.48, 0.46], direct: true,  gt: true,  gtLabel: "LiDAR GT" },
    { id: "smbu",       focus: [0.50, 0.48], direct: true,  gt: true,  gtLabel: "LiDAR GT" },
    { id: "campus",     focus: [0.37, 0.85], direct: false, gt: false, gtLabel: "LiDAR GT" },
    { id: "residence",  focus: [0.56, 0.25], direct: false, gt: false, gtLabel: "LiDAR GT" },
    { id: "sciart",     focus: [0.54, 0.45], direct: false, gt: false, gtLabel: "LiDAR GT" },
    { id: "usegeo1",    focus: [0.36, 0.62], direct: true,  gt: true,  gtLabel: "MVS Ref"  },
    { id: "usegeo2",    focus: [0.50, 0.50], direct: true,  gt: true,  gtLabel: "MVS Ref"  },
    { id: "usegeo3",    focus: [0.50, 0.50], direct: true,  gt: true,  gtLabel: "MVS Ref"  }
  ]
};
