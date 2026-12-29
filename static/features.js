/* ==========================================================================
   Velvet Cinema · V2 Feature Modules
   1. Fullscreen Immersive Reels (Wheel / Arrow / Touch Swipe)
   2. Real-time Ambilight Glow + Video Studio Enhancer (Filter / Zoom / Pan / Mirror)
   3. Creators 4-Panel Mosaic Showcase Wall
   4. Multi-Screen Ambient Video Wall (2x2 / 3x2 + Single-Tile Audio Focus)
   5. Midnight 8/16-Contender Tournament PK Arena
   6. On-demand LAN Mobile Access + Offline QR & PIN
   ========================================================================== */

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function waitForApp(cb) {
    if (window.VelvetApp) return cb(window.VelvetApp);
    setTimeout(() => waitForApp(cb), 30);
  }

  waitForApp((app) => {
    const {
      state,
      api,
      toast,
      thumbUrl,
      fmtDuration,
      fmtBytes,
      escHtml,
      openPlayer,
      pushToQueue,
      loadStats,
      selectCollection,
      syncItemInGrid,
      showVideoToast,
    } = app;

    // ========================================================================
    // Shared Helper: Ambilight Frame Sampler
    // ========================================================================
    function createAmbilightController(videoEl, canvasEl) {
      let enabled = true;
      let rafId = null;
      let lastDraw = 0;
      const ctx = canvasEl.getContext("2d", { willReadFrequently: false });

      function tick(now) {
        rafId = requestAnimationFrame(tick);
        if (!enabled || !videoEl || videoEl.paused || videoEl.readyState < 2) return;
        if (now - lastDraw < 85) return; // ~12fps ultra-low CPU
        lastDraw = now;
        try {
          ctx.drawImage(videoEl, 0, 0, canvasEl.width, canvasEl.height);
        } catch {}
      }

      return {
        start() {
          if (!rafId) rafId = requestAnimationFrame(tick);
        },
        stop() {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
        },
        setEnabled(val) {
          enabled = !!val;
          canvasEl.classList.toggle("off", !enabled);
        },
        isEnabled() {
          return enabled;
        },
      };
    }

    // ========================================================================
    // 1. Screening Room: Ambilight + Video Enhancer (Filters / Zoom / Pan / Mirror)
    // ========================================================================
    const mainVideo = $("mainVideo");
    const mainAmbilight = createAmbilightController(mainVideo, $("ambilightCanvas"));
    mainAmbilight.start();

    const enhancer = {
      brightness: 1,
      contrast: 1,
      saturate: 1,
      sepia: 0,
      zoom: 1,
      panX: 0,
      panY: 0,
      mirror: false,
      coverFill: false,
    };

    const PRESETS = {
      normal: { brightness: 1.0, contrast: 1.0, saturate: 1.0, sepia: 0 },
      bright: { brightness: 1.25, contrast: 1.08, saturate: 1.05, sepia: 0 },
      cinema: { brightness: 1.02, contrast: 1.12, saturate: 1.18, sepia: 0.14 },
      vivid: { brightness: 1.08, contrast: 1.18, saturate: 1.35, sepia: 0 },
    };

    function applyEnhancer() {
      const filterStr = `brightness(${enhancer.brightness}) contrast(${enhancer.contrast}) saturate(${enhancer.saturate}) sepia(${enhancer.sepia})`;
      mainVideo.style.filter = filterStr;

      const scaleX = enhancer.mirror ? -enhancer.zoom : enhancer.zoom;
      const scaleY = enhancer.zoom;
      mainVideo.style.transform = `translate(${enhancer.panX}px, ${enhancer.panY}px) scale(${scaleX}, ${scaleY})`;
      mainVideo.classList.toggle("cover-fill", enhancer.coverFill);

      $("videoViewport").classList.toggle("zoomed", enhancer.zoom > 1.02);
      $("rngBrightness").value = String(enhancer.brightness);
      $("valBrightness").textContent = enhancer.brightness.toFixed(2);
      $("rngContrast").value = String(enhancer.contrast);
      $("valContrast").textContent = enhancer.contrast.toFixed(2);
      $("rngSaturate").value = String(enhancer.saturate);
      $("valSaturate").textContent = enhancer.saturate.toFixed(2);
      $("rngZoom").value = String(enhancer.zoom);
      $("valZoom").textContent = `${enhancer.zoom.toFixed(1)}x`;
      $("btnMirrorVideo").classList.toggle("active", enhancer.mirror);
      $("btnCoverFill").classList.toggle("active", enhancer.coverFill);
    }

    function resetEnhancer() {
      Object.assign(enhancer, {
        brightness: 1,
        contrast: 1,
        saturate: 1,
        sepia: 0,
        zoom: 1,
        panX: 0,
        panY: 0,
        mirror: false,
        coverFill: false,
      });
      $("enhancerPresets").querySelectorAll(".preset-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.preset === "normal");
      });
      applyEnhancer();
    }

    $("btnToggleAmbilight").addEventListener("click", () => {
      const next = !mainAmbilight.isEnabled();
      mainAmbilight.setEnabled(next);
      $("btnToggleAmbilight").classList.toggle("active", next);
      showVideoToast(next ? "🌈 已开启实时流光背光" : "已关闭流光背光");
    });

    $("btnToggleEnhancer").addEventListener("click", () => {
      const pop = $("enhancerPopover");
      const open = pop.classList.toggle("hidden");
      $("btnToggleEnhancer").classList.toggle("active", !open);
    });

    $("btnResetEnhancer").addEventListener("click", () => {
      resetEnhancer();
      showVideoToast("已复原画质与缩放");
    });

    $("enhancerPresets").querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = PRESETS[btn.dataset.preset];
        if (!p) return;
        Object.assign(enhancer, p);
        $("enhancerPresets").querySelectorAll(".preset-btn").forEach((b) => b.classList.toggle("active", b === btn));
        applyEnhancer();
        showVideoToast(`🎨 已切换「${btn.textContent}」`);
      });
    });

    $("rngBrightness").addEventListener("input", (e) => {
      enhancer.brightness = Number(e.target.value);
      applyEnhancer();
    });
    $("rngContrast").addEventListener("input", (e) => {
      enhancer.contrast = Number(e.target.value);
      applyEnhancer();
    });
    $("rngSaturate").addEventListener("input", (e) => {
      enhancer.saturate = Number(e.target.value);
      applyEnhancer();
    });
    $("rngZoom").addEventListener("input", (e) => {
      enhancer.zoom = Number(e.target.value);
      if (enhancer.zoom <= 1.02) {
        enhancer.panX = 0;
        enhancer.panY = 0;
      }
      applyEnhancer();
    });
    $("btnMirrorVideo").addEventListener("click", () => {
      enhancer.mirror = !enhancer.mirror;
      applyEnhancer();
    });
    $("btnCoverFill").addEventListener("click", () => {
      enhancer.coverFill = !enhancer.coverFill;
      applyEnhancer();
    });

    // Ctrl + Wheel Zoom & Drag Pan on Video Viewport
    const viewport = $("videoViewport");
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let origPanX = 0;
    let origPanY = 0;

    viewport.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const delta = e.deltaY < 0 ? 0.15 : -0.15;
        enhancer.zoom = Math.max(1, Math.min(3, +(enhancer.zoom + delta).toFixed(2)));
        if (enhancer.zoom <= 1.02) {
          enhancer.panX = 0;
          enhancer.panY = 0;
        }
        applyEnhancer();
        showVideoToast(`🔍 缩放 ${enhancer.zoom.toFixed(1)}x`);
      },
      { passive: false }
    );

    viewport.addEventListener("mousedown", (e) => {
      if (enhancer.zoom <= 1.02 || e.button !== 0) return;
      isDragging = true;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      origPanX = enhancer.panX;
      origPanY = enhancer.panY;
      viewport.classList.add("dragging");
    });
    window.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      enhancer.panX = origPanX + (e.clientX - dragStartX);
      enhancer.panY = origPanY + (e.clientY - dragStartY);
      applyEnhancer();
    });
    window.addEventListener("mouseup", () => {
      if (isDragging) {
        isDragging = false;
        viewport.classList.remove("dragging");
      }
    });
    viewport.addEventListener("dblclick", () => {
      if (enhancer.zoom > 1.02) {
        enhancer.zoom = 1;
        enhancer.panX = 0;
        enhancer.panY = 0;
        applyEnhancer();
        showVideoToast("🔍 已还原 1.0x");
      }
    });

    // ========================================================================
    // 2. Creators 4-Panel Mosaic Showcase Wall
    // ========================================================================
    let creatorsObserver = null;
    let creatorsWallActive = false;

    function showCreatorsWall(show) {
      creatorsWallActive = show;
      $("creatorsStage").classList.toggle("hidden", !show);
      $("videoGrid").classList.toggle("hidden", show);
      $("pagination").classList.toggle("hidden", show);
      $("emptyState").classList.toggle("hidden", show || state.items.length > 0);
      document.querySelector(".stage-toolbar").classList.toggle("hidden", show);
      $("dateFilterBar")?.classList.toggle("hidden", show);
      if (show) {
        $("heroLounge").classList.add("hidden");
        $("recentStrip").classList.add("hidden");
        $("shelfNav").querySelectorAll(".shelf-item").forEach((b) => b.classList.remove("active"));
        $("btnCreatorsWallNav").classList.add("active");
        renderCreatorsWall();
        document.querySelector(".main-stage").scrollTo({ top: 0, behavior: "smooth" });
      } else {
        $("btnCreatorsWallNav").classList.remove("active");
      }
    }

    function renderCreatorsWall() {
      const kw = ($("creatorsWallSearch").value || "").trim().toLowerCase();
      const sort = $("creatorsWallSort").value || "code";

      let list = [...state.collections].filter((c) => {
        if (!kw) return true;
        return c.collection_name.toLowerCase().includes(kw) || c.folder_raw.toLowerCase().includes(kw);
      });

      list.sort((a, b) => {
        if (sort === "count") return b.video_count - a.video_count;
        if (sort === "unwatched") return (b.video_count - b.watched_count) - (a.video_count - a.watched_count);
        if (sort === "watched") return b.watched_count - a.watched_count;
        if (sort === "name") return a.collection_name.localeCompare(b.collection_name, "zh-CN");
        return a.folder_raw.localeCompare(b.folder_raw);
      });

      $("creatorsWallSub").textContent = `共 ${list.length} 个作者/分类合集 · 点卡片进入详情，或悬停一键刷片/铺满电视墙`;

      if (creatorsObserver) creatorsObserver.disconnect();
      creatorsObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.querySelectorAll("img[data-src]").forEach((img) => {
                if (!img.src) img.src = img.dataset.src;
              });
              creatorsObserver.unobserve(entry.target);
            }
          }
        },
        { rootMargin: "260px 0px" }
      );

      const grid = $("creatorsGrid");
      grid.innerHTML = list
        .map((c) => {
          const ids = (c.sample_video_ids || [c.sample_video_id]).slice(0, 4);
          const mClass = `m-${Math.min(4, Math.max(1, ids.length))}`;
          const imgsHtml = ids
            .map((id) => `<img data-src="/api/thumb/${id}" alt="" />`)
            .join("");
          const pct = c.video_count ? Math.round((c.watched_count / c.video_count) * 100) : 0;
          return `
          <article class="creator-card" data-folder="${escHtml(c.folder_raw)}">
            <div class="mosaic-box ${mClass}">
              ${imgsHtml}
              <div class="mosaic-overlay">
                <button class="card-mini-btn" data-act="reels" title="全屏刷这个合集">📱 开刷</button>
                <button class="card-mini-btn" data-act="wall" title="把这个合集铺满多屏电视墙">📺 电视墙</button>
              </div>
            </div>
            <div class="creator-body">
              <div class="creator-title-row">
                ${c.folder_code ? `<span class="col-code">${escHtml(c.folder_code)}</span>` : ""}
                <span class="creator-name" title="${escHtml(c.folder_raw)}">${escHtml(c.collection_name)}</span>
              </div>
              <div class="creator-meta-row">
                <span>${c.video_count} 部影片 · ${fmtBytes(c.total_size)}</span>
                <span>已看 ${c.watched_count}/${c.video_count}</span>
              </div>
              <div class="col-progress"><div class="col-progress-fill" style="width:${pct}%"></div></div>
            </div>
          </article>`;
        })
        .join("");

      grid.querySelectorAll(".creator-card").forEach((card) => {
        card.querySelectorAll("img").forEach((img) => {
          img.addEventListener("load", () => img.classList.add("loaded"));
        });
        creatorsObserver.observe(card);

        card.addEventListener("click", (e) => {
          const folder = card.dataset.folder;
          const btn = e.target.closest("button");
          if (btn) {
            e.stopPropagation();
            if (btn.dataset.act === "reels") openReels("scoped", folder);
            if (btn.dataset.act === "wall") openVideoWall("scoped", folder);
            return;
          }
          showCreatorsWall(false);
          selectCollection(folder);
        });
      });
    }

    $("btnCreatorsWallNav").addEventListener("click", () => showCreatorsWall(true));
    $("btnBackToVideos").addEventListener("click", () => {
      showCreatorsWall(false);
      app.loadVideos(false);
    });
    $("creatorsWallSearch").addEventListener("input", renderCreatorsWall);
    $("creatorsWallSort").addEventListener("change", renderCreatorsWall);

    // Clicking any regular shelf or sidebar collection exits Creators Wall automatically
    $("shelfNav").querySelectorAll(".shelf-item[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (creatorsWallActive) showCreatorsWall(false);
      });
    });
    $("collectionList").addEventListener("click", () => {
      if (creatorsWallActive) showCreatorsWall(false);
    });
    $("btnBrandHome").addEventListener("click", () => {
      if (creatorsWallActive) showCreatorsWall(false);
    });

    // ========================================================================
    // 3. Fullscreen Immersive Reels (TikTok / StashReels Style)
    // ========================================================================
    const reels = {
      open: false,
      mode: "dusty",
      scopedCollection: "",
      scopedPayload: null,
      scopedLabel: "",
      totalInScope: 0,
      items: [],
      index: 0,
      seenIds: [],
      loading: false,
      loopSingle: true,
      muted: false,
      watchRecorded: false,
      wheelLockUntil: 0,
    };

    const reelsVideo = $("reelsVideo");
    const reelsAmbilight = createAmbilightController(reelsVideo, $("reelsAmbilight"));

    async function fetchReelsBatch(reset = false) {
      if (reels.loading) return;
      reels.loading = true;
      try {
        const payload = {
          mode: reels.mode === "scoped" ? "random" : reels.mode,
          limit: 20,
          exclude_ids: reset ? [] : reels.seenIds.slice(-180),
        };
        if (reels.mode === "scoped" && reels.scopedPayload) {
          Object.assign(payload, reels.scopedPayload);
        }
        const res = await api("/api/feed", { method: "POST", body: JSON.stringify(payload) });
        const batch = res.items || [];
        if (typeof res.total_in_scope === "number") {
          reels.totalInScope = res.total_in_scope;
        }
        if (res.looped_scope && !reset) {
          reels.seenIds = batch.map((x) => x.id);
        }
        if (reset) {
          reels.items = batch;
          reels.index = 0;
          reels.seenIds = batch.map((x) => x.id);
        } else {
          reels.items.push(...batch);
          reels.seenIds.push(...batch.map((x) => x.id));
        }
      } catch (e) {
        toast(e.message);
      } finally {
        reels.loading = false;
      }
    }

    async function openReels(mode = "auto", collectionOverride = "") {
      reels.open = true;

      if (collectionOverride) {
        const col = state.collections.find((c) => c.folder_raw === collectionOverride);
        reels.scopedCollection = collectionOverride;
        reels.scopedPayload = { collection: collectionOverride };
        reels.scopedLabel = col ? col.collection_name : collectionOverride;
        reels.mode = "scoped";
      } else {
        const sc = app.getActiveScopeInfo ? app.getActiveScopeInfo() : { hasScope: false, label: "", payload: {} };
        reels.scopedCollection = state.collection || "";
        reels.scopedPayload = sc.hasScope ? { ...sc.payload } : null;
        reels.scopedLabel = sc.label || "";
        if (mode === "auto" || mode === "scoped") {
          reels.mode = sc.hasScope ? "scoped" : "dusty";
        } else {
          reels.mode = mode;
        }
      }

      const scopedPill = $("reelsScopedPill");
      if (reels.scopedPayload) {
        scopedPill.classList.remove("hidden");
        scopedPill.textContent = `🎯 ${reels.scopedLabel || "当前筛选"}`;
      } else {
        scopedPill.classList.add("hidden");
      }

      $("reelsModes").querySelectorAll(".mode-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.mode === reels.mode);
      });

      $("reelsOverlay").classList.remove("hidden");
      reelsAmbilight.start();
      await fetchReelsBatch(true);
      if (!reels.items.length) {
        toast("当前筛选时间/范围内没有符合条件的影片");
        closeReels();
        return;
      }
      playReelAt(0);
    }

    function closeReels() {
      reels.open = false;
      if (document.fullscreenElement === $("reelsOverlay")) {
        document.exitFullscreen?.().catch(() => {});
      }
      clearTimeout(reelsIdleTimer);
      $("reelsOverlay").classList.remove("hud-idle", "is-fullscreen");
      reelsAmbilight.stop();
      reelsVideo.pause();
      reelsVideo.removeAttribute("src");
      reelsVideo.load();
      $("reelsOverlay").classList.add("hidden");
      loadStats();
    }

    function playReelAt(idx) {
      if (idx < 0) {
        toast("已经是第一部啦");
        return;
      }
      if (idx >= reels.items.length) {
        toast("正在补充新片单…");
        fetchReelsBatch(false).then(() => {
          if (idx < reels.items.length) playReelAt(idx);
        });
        return;
      }
      reels.index = idx;
      reels.watchRecorded = false;
      const v = reels.items[idx];

      // Preload more when nearing end
      if (reels.items.length - idx <= 5) {
        fetchReelsBatch(false);
      }

      reelsVideo.loop = reels.loopSingle;
      reelsVideo.muted = reels.muted;
      reelsVideo.src = `/api/stream/${v.id}`;
      reelsVideo.play().catch(() => {});
      $("reelsPauseBadge").classList.add("hidden");
      renderReelHUD(v);
    }

    function renderReelHUD(v) {
      const totalLabel = reels.totalInScope > 0 ? reels.totalInScope : reels.items.length;
      $("reelsCounter").textContent = `${reels.index + 1} / ${totalLabel}`;
      $("reelsColBadge").textContent = v.folder_code ? `${v.folder_code} · ${v.collection_name}` : v.collection_name;
      $("reelsStatusBadge").textContent = v.watched_count > 0 ? `✓ 看过 ${v.watched_count} 次` : "✦ 首次启封";
      $("reelsTitle").textContent = v.title;

      $("btnReelFav").classList.toggle("active", !!v.is_favorite);
      $("reelFavIcon").textContent = v.is_favorite ? "♥" : "♡";

      $("btnReelStar").classList.toggle("gold-active", (v.rating || 0) > 0);
      $("reelStarText").textContent = v.rating > 0 ? `${v.rating} ★` : "打星";

      $("reelLoopIcon").textContent = reels.loopSingle ? "🔁" : "⏭";
      $("reelLoopText").textContent = reels.loopSingle ? "循环" : "连播";
      $("reelMuteIcon").textContent = reels.muted ? "🔇" : "🔊";

      // Update Left Floating Creator Card
      const col = state.collections.find((c) => c.folder_raw === v.folder_raw);
      const codeEl = $("rcCode");
      if (v.folder_code) {
        codeEl.textContent = v.folder_code;
        codeEl.classList.remove("hidden");
      } else {
        codeEl.classList.add("hidden");
      }
      $("rcName").textContent = v.collection_name || v.folder_raw;

      if (col) {
        const pct = col.video_count ? Math.round((col.watched_count / col.video_count) * 100) : 0;
        const favTxt = col.favorite_count > 0 ? ` · ❤️ ${col.favorite_count}` : "";
        $("rcSub").textContent = `收录 ${col.video_count} 部作品 · ${fmtBytes(col.total_size)}${favTxt}`;
        $("rcWatchedText").textContent = `已拆封 ${col.watched_count} / ${col.video_count}`;
        $("rcPctText").textContent = `${pct}%`;
        $("rcProgressFill").style.width = `${pct}%`;
      } else {
        $("rcSub").textContent = `所属文件夹：${v.folder_raw}`;
        $("rcWatchedText").textContent = v.watched_count > 0 ? `本片已看 ${v.watched_count} 次` : "首次启封";
        $("rcPctText").textContent = "";
        $("rcProgressFill").style.width = "0%";
      }

      const metaParts = [];
      if (v.placed_at) metaParts.push(`入库 ${v.placed_at}`);
      if (v.width && v.height) metaParts.push(`${v.width}×${v.height}`);
      if (v.duration > 0) metaParts.push(fmtDuration(v.duration));
      if (v.size_bytes) metaParts.push(fmtBytes(v.size_bytes));
      if (v.subfolder) metaParts.push(`子目录: ${v.subfolder}`);
      $("rcFilmMeta").textContent = metaParts.join(" · ");

      const noteEl = $("rcNote");
      if (v.note && v.note.trim()) {
        noteEl.textContent = `“${v.note.trim()}”`;
        noteEl.classList.remove("hidden");
      } else {
        noteEl.classList.add("hidden");
      }

      const onlyBtn = $("btnReelOnlyCreator");
      const alreadyScoped = reels.mode === "scoped" && reels.scopedCollection === v.folder_raw;
      onlyBtn.classList.toggle("active", alreadyScoped);
      onlyBtn.textContent = alreadyScoped ? "✓ 本合集流" : "📱 只刷TA";
    }

    // Reels Fullscreen, Fit-Cover, Creator Card Hide/Opacity & Auto-Fade HUD
    let reelsIdleTimer = null;
    let reelFitCover = false;
    let rcHidden = localStorage.getItem("vc_rc_hidden") === "1";
    let rcOpacity = Math.max(10, Math.min(100, Number(localStorage.getItem("vc_rc_opacity") || 85)));

    function applyCreatorCardPrefs() {
      const card = $("reelsCreatorCard");
      const restore = $("btnRcShow");
      card.classList.toggle("hidden", rcHidden);
      restore.classList.toggle("hidden", !rcHidden);
      card.style.opacity = String(rcOpacity / 100);
      $("rngRcOpacity").value = String(rcOpacity);
      $("rcOpacityVal").textContent = `${rcOpacity}%`;
    }

    applyCreatorCardPrefs();

    $("btnRcHide").addEventListener("click", () => {
      rcHidden = true;
      localStorage.setItem("vc_rc_hidden", "1");
      applyCreatorCardPrefs();
    });
    $("btnRcShow").addEventListener("click", () => {
      rcHidden = false;
      localStorage.setItem("vc_rc_hidden", "0");
      applyCreatorCardPrefs();
    });
    $("rngRcOpacity").addEventListener("input", (e) => {
      rcOpacity = Number(e.target.value);
      localStorage.setItem("vc_rc_opacity", String(rcOpacity));
      applyCreatorCardPrefs();
    });

    function toggleReelFit() {
      reelFitCover = !reelFitCover;
      reelsVideo.classList.toggle("fill-cover", reelFitCover);
      $("btnReelFit").classList.toggle("gold-active", reelFitCover);
      $("reelFitText").textContent = reelFitCover ? "铺满" : "完整";
      toast(reelFitCover ? "📐 已切换为无黑边铺满全屏" : "📐 已切换为完整画面比例");
    }

    $("btnReelFit").addEventListener("click", toggleReelFit);

    function bumpReelsHud() {
      const ov = $("reelsOverlay");
      ov.classList.remove("hud-idle");
      clearTimeout(reelsIdleTimer);
      if (reels.open && ov.classList.contains("is-fullscreen")) {
        reelsIdleTimer = setTimeout(() => {
          if (reels.open && ov.classList.contains("is-fullscreen") && !reelsVideo.paused) {
            ov.classList.add("hud-idle");
          }
        }, 2200);
      }
    }

    function toggleReelsFullscreen() {
      const ov = $("reelsOverlay");
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      } else if (ov.requestFullscreen) {
        ov.requestFullscreen().catch(() => {
          reelsVideo.requestFullscreen?.().catch(() => {});
        });
      } else if (reelsVideo.requestFullscreen) {
        reelsVideo.requestFullscreen().catch(() => {});
      }
    }

    document.addEventListener("fullscreenchange", () => {
      const isFs = document.fullscreenElement === $("reelsOverlay");
      $("reelsOverlay").classList.toggle("is-fullscreen", isFs);
      $("btnReelFullscreen").classList.toggle("gold-active", isFs);
      $("reelFsIcon").textContent = isFs ? "🗗" : "⛶";
      $("reelFsText").textContent = isFs ? "退出全屏" : "全屏";
      if (!isFs) {
        clearTimeout(reelsIdleTimer);
        $("reelsOverlay").classList.remove("hud-idle");
      } else {
        bumpReelsHud();
      }
    });

    $("reelsOverlay").addEventListener("mousemove", bumpReelsHud);
    $("reelsStage").addEventListener("dblclick", (e) => {
      e.stopPropagation();
      toggleReelsFullscreen();
    });

    // Floating File Location Helper (shared by Reels & Screening Room)
    let lastLocatedVidId = null;
    let lastLocatedPaths = { abs_path: "", folder_path: "" };

    async function revealAndShowPath(vidId) {
      lastLocatedVidId = vidId;
      try {
        const res = await api(`/api/videos/${vidId}/reveal`, { method: "POST" });
        if (res.abs_path) {
          lastLocatedPaths = { abs_path: res.abs_path, folder_path: res.folder_path || "" };
          $("fpFullPath").textContent = res.abs_path;
          $("filePathBar").classList.remove("hidden");
        }
        toast("🗂️ 已置顶弹出文件夹并选中文件");
      } catch (e) {
        toast(e.message);
      }
    }

    window.VelvetRevealFile = revealAndShowPath;

    $("btnCloseFilePathBar").addEventListener("click", () => $("filePathBar").classList.add("hidden"));
    $("btnCopyFullPath").addEventListener("click", () => {
      if (!lastLocatedPaths.abs_path) return;
      navigator.clipboard?.writeText(lastLocatedPaths.abs_path);
      toast("📋 已复制完整文件路径");
    });
    $("btnCopyFolderPath").addEventListener("click", () => {
      if (!lastLocatedPaths.folder_path) return;
      navigator.clipboard?.writeText(lastLocatedPaths.folder_path);
      toast("📁 已复制所在文件夹路径");
    });
    $("btnRepopExplorer").addEventListener("click", () => {
      if (lastLocatedVidId) revealAndShowPath(lastLocatedVidId);
    });

    // Safe Video Delete Confirmation Modal Controller
    let pendingDeleteCtx = null;

    function openDeleteConfirm(video, hooks = {}) {
      pendingDeleteCtx = { video, ...hooks };
      $("delVideoTitle").textContent = video.title || video.filename || "未命名视频";
      $("delVideoPath").textContent = video.abs_path || `${video.folder_raw}\\${video.filename || ""}`;
      $("chkDeletePermanent").checked = false;
      updateDeleteBtnText();
      $("btnConfirmDelete").disabled = false;
      $("deleteConfirmModal").classList.remove("hidden");
    }

    function updateDeleteBtnText() {
      const perm = $("chkDeletePermanent").checked;
      $("btnConfirmDelete").textContent = perm ? "⚠️ 确认彻底永久删除" : "🗑️ 确认移入回收站";
      $("delModeHint").textContent = perm
        ? "⚠️ 警告：文件将从磁盘永久清除，不经过回收站且无法恢复！"
        : "默认操作：移入 Windows 回收站（立刻从对应文件夹消失，误删可找回）";
    }

    function closeDeleteModal() {
      pendingDeleteCtx = null;
      $("deleteConfirmModal").classList.add("hidden");
    }

    $("chkDeletePermanent").addEventListener("change", updateDeleteBtnText);
    $("btnCloseDeleteModal").addEventListener("click", closeDeleteModal);
    $("btnCancelDelete").addEventListener("click", closeDeleteModal);
    $("deleteConfirmModal").addEventListener("click", (e) => {
      if (e.target === $("deleteConfirmModal")) closeDeleteModal();
    });

    $("btnConfirmDelete").addEventListener("click", async () => {
      if (!pendingDeleteCtx) return;
      const { video, beforeDelete, afterDelete } = pendingDeleteCtx;
      const permanent = $("chkDeletePermanent").checked;
      $("btnConfirmDelete").disabled = true;
      $("btnConfirmDelete").textContent = "正在删除…";

      try {
        if (beforeDelete) beforeDelete();
        // Brief pause so browser cleanly closes active HTTP Range stream before Windows deletes file
        await new Promise((r) => setTimeout(r, 180));
        const res = await api(`/api/videos/${video.id}?permanent=${permanent ? "1" : "0"}`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error(res.error || "删除失败");
        closeDeleteModal();
        toast(permanent ? "🗑️ 已从磁盘彻底删除该视频" : "🗑️ 已从原文件夹删除并移入回收站");
        if (afterDelete) afterDelete();
      } catch (err) {
        $("btnConfirmDelete").disabled = false;
        updateDeleteBtnText();
        toast(`删除失败：${err.message}`, 4000);
      }
    });

    window.VelvetConfirmDelete = openDeleteConfirm;

    async function reelToggleFav() {
      const v = reels.items[reels.index];
      if (!v) return;
      const next = !v.is_favorite;
      const res = await api(`/api/videos/${v.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_favorite: next }),
      });
      if (res.video) {
        Object.assign(v, res.video);
        renderReelHUD(v);
        syncItemInGrid(v);
        toast(next ? "❤️ 已收藏这部影片" : "已取消收藏");
      }
    }

    async function reelSetRating(stars) {
      const v = reels.items[reels.index];
      if (!v) return;
      const res = await api(`/api/videos/${v.id}`, {
        method: "PATCH",
        body: JSON.stringify({ rating: stars }),
      });
      if (res.video) {
        Object.assign(v, res.video);
        renderReelHUD(v);
        syncItemInGrid(v);
        toast(`★ 已评 ${stars} 星`);
      }
    }

    reelsVideo.addEventListener("timeupdate", () => {
      if (!reels.open) return;
      const cur = reelsVideo.currentTime || 0;
      const dur = reelsVideo.duration || 0;
      $("reelsTimeText").textContent = `${fmtDuration(cur) || "00:00"} / ${fmtDuration(dur) || "00:00"}`;
      if (dur > 0) {
        $("reelsProgressFill").style.width = `${Math.min(100, (cur / dur) * 100)}%`;
      }
      const v = reels.items[reels.index];
      if (v && !reels.watchRecorded && cur >= Math.min(6, dur > 0 ? dur * 0.35 : 6)) {
        reels.watchRecorded = true;
        api(`/api/videos/${v.id}/watch`, { method: "POST" })
          .then((res) => {
            if (res.video) {
              Object.assign(v, res.video);
              renderReelHUD(v);
            }
          })
          .catch(() => {});
      }
    });

    reelsVideo.addEventListener("ended", () => {
      if (reels.open && !reels.loopSingle) {
        playReelAt(reels.index + 1);
      }
    });

    $("reelsStage").addEventListener("click", () => {
      if (window.VelvetMobileReelsTouch && window._vcLastTouchHandledAt && Date.now() - window._vcLastTouchHandledAt < 450) {
        return;
      }
      if (reelsVideo.paused) {
        reelsVideo.play().catch(() => {});
        $("reelsPauseBadge").classList.add("hidden");
      } else {
        reelsVideo.pause();
        $("reelsPauseBadge").classList.remove("hidden");
      }
    });

    $("reelsProgressWrap").addEventListener("click", (e) => {
      if (!reelsVideo.duration) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      reelsVideo.currentTime = reelsVideo.duration * ratio;
    });

    // Wheel & Touch Swipe Navigation
    $("reelsOverlay").addEventListener(
      "wheel",
      (e) => {
        if (!reels.open) return;
        e.preventDefault();
        const now = Date.now();
        if (now < reels.wheelLockUntil) return;
        if (Math.abs(e.deltaY) < 18) return;
        reels.wheelLockUntil = now + 340;
        if (e.deltaY > 0) playReelAt(reels.index + 1);
        else playReelAt(reels.index - 1);
      },
      { passive: false }
    );

    let touchStartY = 0;
    $("reelsStage").addEventListener("touchstart", (e) => {
      if (window.VelvetMobileReelsTouch) return;
      touchStartY = e.touches[0].clientY;
    }, { passive: true });
    $("reelsStage").addEventListener("touchend", (e) => {
      if (window.VelvetMobileReelsTouch) return;
      const dy = touchStartY - e.changedTouches[0].clientY;
      if (Math.abs(dy) > 55) {
        if (dy > 0) playReelAt(reels.index + 1);
        else playReelAt(reels.index - 1);
      }
    }, { passive: true });

    $("reelsModes").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", async () => {
        reels.mode = btn.dataset.mode;
        $("reelsModes").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
        await fetchReelsBatch(true);
        if (reels.items.length) playReelAt(0);
      });
    });

    $("btnOpenReels").addEventListener("click", () => openReels("auto"));
    $("btnHeroReels").addEventListener("click", () => openReels("dusty"));
    $("btnScopedReels").addEventListener("click", () => openReels("scoped"));
    $("btnCloseReels").addEventListener("click", closeReels);
    $("btnReelPrev").addEventListener("click", () => playReelAt(reels.index - 1));
    $("btnReelNext").addEventListener("click", () => playReelAt(reels.index + 1));
    $("btnReelFav").addEventListener("click", reelToggleFav);
    $("btnReelQueue").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (v) pushToQueue(v);
    });
    $("btnReelLoop").addEventListener("click", () => {
      reels.loopSingle = !reels.loopSingle;
      reelsVideo.loop = reels.loopSingle;
      const v = reels.items[reels.index];
      if (v) renderReelHUD(v);
      toast(reels.loopSingle ? "🔁 已切换为单片循环" : "⏭ 播完自动切换下一部");
    });
    $("btnReelMute").addEventListener("click", () => {
      reels.muted = !reels.muted;
      reelsVideo.muted = reels.muted;
      const v = reels.items[reels.index];
      if (v) renderReelHUD(v);
    });
    $("btnReelFullscreen").addEventListener("click", toggleReelsFullscreen);
    $("btnReelGoCollection").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (!v) return;
      const folder = v.folder_raw;
      closeReels();
      if (creatorsWallActive) showCreatorsWall(false);
      selectCollection(folder);
      toast(`📂 已进入「${v.collection_name}」合集`);
    });
    $("btnReelOnlyCreator").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (!v) return;
      if (reels.mode === "scoped" && reels.scopedCollection === v.folder_raw) {
        toast("当前已经在刷这位作者的合集啦");
        return;
      }
      openReels("scoped", v.folder_raw);
      toast(`📱 已切换为只刷「${v.collection_name}」`);
    });
    $("btnReelOpenFolder").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (!v) return;
      // Exit fullscreen first so the popped-up Explorer window isn't hidden behind browser fullscreen
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
      revealAndShowPath(v.id);
    });
    $("btnReelJournal").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (!v) return;
      closeReels();
      openPlayer(v.id);
    });
    $("btnReelDelete").addEventListener("click", () => {
      const v = reels.items[reels.index];
      if (!v || !window.VelvetConfirmDelete) return;
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
      // Pause while user confirms so audio doesn't distract
      reelsVideo.pause();
      window.VelvetConfirmDelete(v, {
        beforeDelete: () => {
          reelsVideo.pause();
          reelsVideo.removeAttribute("src");
          reelsVideo.load();
        },
        afterDelete: () => {
          const curIdx = reels.index;
          reels.items.splice(curIdx, 1);
          if (reels.totalInScope > 0) reels.totalInScope -= 1;
          const gridIdx = state.items.findIndex((x) => x.id === v.id);
          if (gridIdx >= 0) state.items.splice(gridIdx, 1);
          loadStats();
          app.loadCollections();
          if (reels.items.length === 0) {
            fetchReelsBatch(true).then(() => {
              if (reels.items.length) playReelAt(0);
              else closeReels();
            });
          } else {
            playReelAt(Math.min(curIdx, reels.items.length - 1));
          }
        },
      });
    });
    $("reelStarDrawer").querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => reelSetRating(Number(btn.dataset.s)));
    });

    // ========================================================================
    // 4. Multi-Screen Ambient Video Wall (2x2 / 3x2 + Single Audio Focus)
    // ========================================================================
    const wall = {
      open: false,
      count: 4,
      mode: "random",
      scopedPayload: null,
      scopedLabel: "",
      items: [],
      focusedIdx: -1,
    };

    async function openVideoWall(mode = "auto", collectionOverride = "") {
      wall.open = true;
      wall.focusedIdx = -1;

      if (collectionOverride) {
        const col = state.collections.find((c) => c.folder_raw === collectionOverride);
        wall.scopedPayload = { collection: collectionOverride };
        wall.scopedLabel = col ? col.collection_name : collectionOverride;
        wall.mode = "scoped";
      } else {
        const sc = app.getActiveScopeInfo ? app.getActiveScopeInfo() : { hasScope: false, label: "", payload: {} };
        wall.scopedPayload = sc.hasScope ? { ...sc.payload } : null;
        wall.scopedLabel = sc.label || "";
        if (mode === "auto" || mode === "scoped") {
          wall.mode = sc.hasScope ? "scoped" : "random";
        } else {
          wall.mode = mode;
        }
      }

      const scopedPill = $("wallScopedPill");
      if (wall.scopedPayload) {
        scopedPill.classList.remove("hidden");
        scopedPill.textContent = `🎯 ${wall.scopedLabel || "当前筛选"}`;
      } else {
        scopedPill.classList.add("hidden");
      }

      $("wallModePills").querySelectorAll(".mode-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.mode === wall.mode);
      });
      $("wallModal").classList.remove("hidden");
      await loadWallVideos();
    }

    function stopAllWallVideos() {
      $("wallGrid").querySelectorAll("video").forEach((v) => {
        try {
          v.pause();
          v.removeAttribute("src");
          v.load();
        } catch {}
      });
    }

    function closeVideoWall() {
      wall.open = false;
      stopAllWallVideos();
      $("wallGrid").innerHTML = "";
      $("wallModal").classList.add("hidden");
    }

    async function loadWallVideos() {
      stopAllWallVideos();
      wall.focusedIdx = -1;
      const payload = {
        mode: wall.mode === "scoped" ? "random" : wall.mode,
        limit: wall.count,
      };
      if (wall.mode === "scoped" && wall.scopedPayload) {
        Object.assign(payload, wall.scopedPayload);
      }
      const res = await api("/api/feed", { method: "POST", body: JSON.stringify(payload) });
      wall.items = res.items || [];
      renderWallGrid();
    }

    function renderWallGrid() {
      const grid = $("wallGrid");
      grid.className = `wall-grid ${wall.count === 6 ? "cols-3" : "cols-2"}`;
      grid.innerHTML = wall.items
        .map(
          (v, i) => `
        <div class="wall-tile" data-idx="${i}" data-vid="${v.id}">
          <video muted playsinline autoplay loop preload="metadata" src="/api/stream/${v.id}"></video>
          <div class="wall-tile-hud">
            <div class="wall-tile-top">
              <span class="card-col-pill">${escHtml(v.collection_name)}</span>
              <span class="card-duration">${fmtDuration(v.duration) || fmtBytes(v.size_bytes)}</span>
            </div>
            <div class="wall-tile-bottom">
              <span class="wall-tile-title" title="${escHtml(v.title)}">${escHtml(v.title)}</span>
              <div class="wall-tile-btns">
                <button class="card-mini-btn" data-act="sound" title="切换只听这一格">🔇</button>
                <button class="card-mini-btn" data-act="swap" title="换一部">🔄</button>
                <button class="card-mini-btn" data-act="open" title="放大进放映室">🎬</button>
              </div>
            </div>
          </div>
        </div>`
        )
        .join("");

      grid.querySelectorAll(".wall-tile").forEach((tile, idx) => {
        const vid = tile.querySelector("video");
        // Start each tile at a lively random moment so wall immediately looks dynamic
        vid.addEventListener("loadedmetadata", () => {
          if (vid.duration > 8) {
            vid.currentTime = vid.duration * (0.12 + Math.random() * 0.55);
          }
          vid.play().catch(() => {});
        });

        tile.addEventListener("click", async (e) => {
          const btn = e.target.closest("button");
          const act = btn ? btn.dataset.act : "sound";
          if (act === "sound") {
            focusWallAudio(idx);
          } else if (act === "open") {
            const vidId = Number(tile.dataset.vid);
            closeVideoWall();
            openPlayer(vidId);
          } else if (act === "swap") {
            await swapWallTile(idx);
          }
        });
      });
    }

    function focusWallAudio(targetIdx) {
      const tiles = $("wallGrid").querySelectorAll(".wall-tile");
      const unmuting = wall.focusedIdx !== targetIdx;
      wall.focusedIdx = unmuting ? targetIdx : -1;
      tiles.forEach((tile, i) => {
        const vid = tile.querySelector("video");
        const soundBtn = tile.querySelector('[data-act="sound"]');
        const active = i === wall.focusedIdx;
        vid.muted = !active;
        tile.classList.toggle("audio-focused", active);
        if (soundBtn) soundBtn.textContent = active ? "🔊" : "🔇";
      });
    }

    async function swapWallTile(idx) {
      const payload = {
        mode: wall.mode === "scoped" ? "random" : wall.mode,
        limit: 1,
        exclude_ids: wall.items.map((x) => x.id),
      };
      if (wall.mode === "scoped" && wall.scopedPayload) {
        Object.assign(payload, wall.scopedPayload);
      }
      const res = await api("/api/feed", { method: "POST", body: JSON.stringify(payload) });
      if (res.items && res.items[0]) {
        wall.items[idx] = res.items[0];
        renderWallGrid();
      }
    }

    $("btnOpenWall").addEventListener("click", () => openVideoWall("auto"));
    $("btnScopedWall").addEventListener("click", () => openVideoWall("scoped"));
    $("btnCloseWall").addEventListener("click", closeVideoWall);
    $("wallModal").addEventListener("click", (e) => {
      if (e.target === $("wallModal")) closeVideoWall();
    });
    $("btnWallRefreshAll").addEventListener("click", loadWallVideos);
    $("btnWallMuteAll").addEventListener("click", () => {
      wall.focusedIdx = -1;
      $("wallGrid").querySelectorAll(".wall-tile").forEach((tile) => {
        tile.classList.remove("audio-focused");
        tile.querySelector("video").muted = true;
        const sb = tile.querySelector('[data-act="sound"]');
        if (sb) sb.textContent = "🔇";
      });
    });
    $("wallLayoutPills").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        wall.count = Number(btn.dataset.count);
        $("wallLayoutPills").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
        loadWallVideos();
      });
    });
    $("wallModePills").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        wall.mode = btn.dataset.mode;
        $("wallModePills").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
        loadWallVideos();
      });
    });

    // ========================================================================
    // 5. Midnight 8 / 16-Contender Tournament PK Arena
    // ========================================================================
    const tour = {
      open: false,
      size: 8,
      pool: "dusty",
      roundItems: [],
      nextRound: [],
      pairIdx: 0,
      semifinalists: [],
      champion: null,
      locked: false,
    };

    function openTournament() {
      tour.open = true;
      $("tournamentModal").classList.remove("hidden");
      $("tourSetup").classList.remove("hidden");
      $("tourArena").classList.add("hidden");
      $("tourChampion").classList.add("hidden");

      const sc = app.getActiveScopeInfo ? app.getActiveScopeInfo() : { hasScope: false, label: "", payload: {} };
      const sp = $("tourScopedPill");
      if (sc.hasScope) {
        sp.classList.remove("hidden");
        sp.textContent = `🎯 ${sc.label || "当前筛选"}`;
        tour.pool = "scoped";
      } else {
        sp.classList.add("hidden");
        if (tour.pool === "scoped") tour.pool = "dusty";
      }
      $("tourPoolPills").querySelectorAll(".mode-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.pool === tour.pool);
      });
    }

    function stopTourVideos() {
      [$("vsVideoLeft"), $("vsVideoRight")].forEach((v) => {
        try {
          v.pause();
          v.removeAttribute("src");
          v.load();
        } catch {}
      });
    }

    function closeTournament() {
      tour.open = false;
      stopTourVideos();
      $("tournamentModal").classList.add("hidden");
    }

    async function startTournament() {
      const payload = {
        mode: tour.pool === "scoped" ? "random" : tour.pool,
        limit: tour.size,
      };
      if (tour.pool === "scoped" && app.getActiveScopeInfo) {
        Object.assign(payload, app.getActiveScopeInfo().payload);
      }
      const res = await api("/api/feed", { method: "POST", body: JSON.stringify(payload) });
      const items = res.items || [];
      if (items.length < 4) {
        toast("当前片池影片不足 4 部，请换一个更大的片池");
        return;
      }
      // Trim to nearest power of 2 (4, 8, or 16)
      const bracketSize = items.length >= 16 ? 16 : items.length >= 8 ? 8 : 4;
      tour.roundItems = items.slice(0, bracketSize);
      tour.nextRound = [];
      tour.pairIdx = 0;
      tour.semifinalists = [];
      tour.champion = null;
      tour.locked = false;

      $("tourSetup").classList.add("hidden");
      $("tourChampion").classList.add("hidden");
      $("tourArena").classList.remove("hidden");
      renderMatchup();
    }

    function renderMatchup() {
      const n = tour.roundItems.length;
      if (n === 4 && tour.pairIdx === 0) {
        tour.semifinalists = [...tour.roundItems];
      }
      const left = tour.roundItems[tour.pairIdx * 2];
      const right = tour.roundItems[tour.pairIdx * 2 + 1];
      const totalPairs = n / 2;
      const roundName =
        n === 2 ? "🏆 终极决赛" : n === 4 ? "🔥 半决赛" : n === 8 ? "⚔️ 八强赛" : "⚔️ 十六强赛";
      $("tourRoundBadge").textContent = `${roundName} · 第 ${tour.pairIdx + 1} / ${totalPairs} 场`;

      setupContender("Left", left);
      setupContender("Right", right);
      document.querySelectorAll(".vs-sound-btn").forEach((b) => (b.textContent = "🔇"));
    }

    function setupContender(side, v) {
      const vid = $(`vsVideo${side}`);
      vid.muted = true;
      vid.poster = thumbUrl(v);
      vid.src = `/api/stream/${v.id}`;
      vid.onloadedmetadata = () => {
        if (vid.duration > 6) vid.currentTime = Math.min(vid.duration * 0.22, 22);
        vid.play().catch(() => {});
      };
      $(`vsCol${side}`).textContent = v.folder_code ? `${v.folder_code} · ${v.collection_name}` : v.collection_name;
      $(`vsTitle${side}`).textContent = v.title;
      $(`vsDur${side}`).textContent = fmtDuration(v.duration) || fmtBytes(v.size_bytes);
    }

    function pickContender(side) {
      if (tour.locked || $("tourArena").classList.contains("hidden")) return;
      tour.locked = true;
      const winner = tour.roundItems[tour.pairIdx * 2 + (side === "left" ? 0 : 1)];
      const card = side === "left" ? $("vsLeft") : $("vsRight");
      card.classList.add("winner-flash");

      setTimeout(() => {
        card.classList.remove("winner-flash");
        tour.nextRound.push(winner);
        tour.pairIdx += 1;
        tour.locked = false;

        if (tour.pairIdx * 2 >= tour.roundItems.length) {
          if (tour.nextRound.length === 1) {
            revealChampion(tour.nextRound[0]);
          } else {
            tour.roundItems = tour.nextRound;
            tour.nextRound = [];
            tour.pairIdx = 0;
            renderMatchup();
          }
        } else {
          renderMatchup();
        }
      }, 280);
    }

    function revealChampion(v) {
      stopTourVideos();
      tour.champion = v;
      $("tourArena").classList.add("hidden");
      $("tourChampion").classList.remove("hidden");

      $("champPoster").src = thumbUrl(v);
      $("champCol").textContent = v.folder_code ? `${v.folder_code} · ${v.collection_name}` : v.collection_name;
      $("champTitle").textContent = v.title;
      const specs = [];
      if (v.width && v.height) specs.push(`${v.width}×${v.height}`);
      if (v.duration) specs.push(fmtDuration(v.duration));
      specs.push(fmtBytes(v.size_bytes));
      $("champSpecs").textContent = specs.join(" · ");
    }

    $("btnOpenTournament").addEventListener("click", openTournament);
    $("btnHeroTournament").addEventListener("click", openTournament);
    $("btnCloseTournament").addEventListener("click", closeTournament);
    $("tournamentModal").addEventListener("click", (e) => {
      if (e.target === $("tournamentModal")) closeTournament();
    });
    $("tourSizePills").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        tour.size = Number(btn.dataset.size);
        $("tourSizePills").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("tourPoolPills").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        tour.pool = btn.dataset.pool;
        $("tourPoolPills").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    $("btnStartTournament").addEventListener("click", startTournament);
    $("btnPickLeft").addEventListener("click", () => pickContender("left"));
    $("btnPickRight").addEventListener("click", () => pickContender("right"));
    document.querySelectorAll(".vs-sound-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const isLeft = btn.dataset.side === "left";
        const target = isLeft ? $("vsVideoLeft") : $("vsVideoRight");
        const other = isLeft ? $("vsVideoRight") : $("vsVideoLeft");
        const nextMuted = !target.muted;
        target.muted = nextMuted;
        other.muted = true;
        document.querySelectorAll(".vs-sound-btn").forEach((b) => (b.textContent = "🔇"));
        if (!nextMuted) btn.textContent = "🔊";
      });
    });
    $("btnChampPlay").addEventListener("click", () => {
      if (!tour.champion) return;
      const vidId = tour.champion.id;
      closeTournament();
      openPlayer(vidId);
    });
    $("btnChampQueueTop").addEventListener("click", () => {
      const tops = tour.semifinalists.length ? tour.semifinalists : tour.champion ? [tour.champion] : [];
      tops.forEach((v) => pushToQueue(v));
      toast(`🎞️ 已将 ${tops.length} 部晋级佳作加入今晚片单`);
    });
    $("btnChampRestart").addEventListener("click", openTournament);

    // ========================================================================
    // 6. On-demand LAN Mobile Access + Offline QR Code & PIN
    // ========================================================================
    function renderLanStatus(d) {
      if (!d) return;
      $("chkLanEnabled").checked = !!d.enabled;
      $("btnLanQuick").classList.toggle("active", !!d.enabled);
      $("lanPanel").classList.toggle("hidden", !d.enabled);

      if (d.enabled) {
        $("lanQrBox").innerHTML = d.qr_svg || "";
        $("lanPinText").textContent = d.pin || "----";
        $("lanUrlText").textContent = d.url || "";

        const sel = $("lanIpSelect");
        sel.innerHTML = (d.ips || [d.active_ip])
          .map((ip) => `<option value="${escHtml(ip)}" ${ip === d.active_ip ? "selected" : ""}>本机网卡：${escHtml(ip)}</option>`)
          .join("");

        const diag = $("lanDiagText");
        if (diag) {
          if (d.self_ok === true) {
            diag.style.color = "#8ab87a";
            diag.textContent = "✅ 本机局域网通道畅通！请确保手机连着同一个 Wi-Fi（不要用手机流量，也不要在手机端开全局代理）直接扫码即可。";
          } else if (d.self_ok === false) {
            diag.style.color = "#f09d81";
            diag.textContent = "⚠️ 检测到本机局域网回包被拦截（常见于电脑开启了代理/加速器 TUN 虚拟网卡）。请在代理软件中关闭 TUN 模式或开启「绕过局域网」，然后点下方重新检测。";
          } else {
            diag.textContent = "";
          }
        }
      }
    }

    async function loadLanStatus() {
      try {
        const d = await api("/api/lan/status");
        renderLanStatus(d);
      } catch {}
    }

    $("btnLanQuick").addEventListener("click", () => {
      $("settingsModal").classList.remove("hidden");
      loadLanStatus();
    });
    $("btnOpenSettings").addEventListener("click", loadLanStatus);

    $("chkLanEnabled").addEventListener("change", async (e) => {
      const enabled = e.target.checked;
      try {
        const d = await api("/api/lan/toggle", {
          method: "POST",
          body: JSON.stringify({ enabled }),
        });
        if (!d.ok) throw new Error(d.error || "操作失败");
        renderLanStatus(d);
        toast(enabled ? `📲 手机躺看已开启（口令 ${d.pin}）` : "已关闭局域网访问并释放端口");
      } catch (err) {
        e.target.checked = !enabled;
        toast(err.message);
      }
    });

    $("lanIpSelect").addEventListener("change", async (e) => {
      const d = await api("/api/lan/toggle", {
        method: "POST",
        body: JSON.stringify({ ip: e.target.value }),
      });
      renderLanStatus(d);
    });

    $("btnLanNewPin").addEventListener("click", async () => {
      const d = await api("/api/lan/toggle", {
        method: "POST",
        body: JSON.stringify({ regenerate_pin: true }),
      });
      renderLanStatus(d);
      toast(`已更新口令：${d.pin}`);
    });

    $("btnLanRecheck").addEventListener("click", async () => {
      await loadLanStatus();
      toast("已完成连通性复测");
    });

    // ========================================================================
    // Additional Keyboard Shortcuts (Reels / Tournament / Quick Launch)
    // ========================================================================
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";
      if (typing) return;

      // Close delete modal on Esc first
      if (!$("deleteConfirmModal").classList.contains("hidden")) {
        if (e.key === "Escape") closeDeleteModal();
        return;
      }

      // Reels shortcuts
      if (reels.open) {
        if (e.key === "Escape") {
          closeReels();
        } else if (e.key === "ArrowDown" || e.key === "j" || e.key === "J") {
          e.preventDefault();
          playReelAt(reels.index + 1);
        } else if (e.key === "ArrowUp" || e.key === "k" || e.key === "K") {
          e.preventDefault();
          playReelAt(reels.index - 1);
        } else if (e.key === " ") {
          e.preventDefault();
          $("reelsStage").click();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          reelsVideo.currentTime = Math.min(reelsVideo.duration || 0, reelsVideo.currentTime + 5);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          reelsVideo.currentTime = Math.max(0, reelsVideo.currentTime - 5);
        } else if (e.key === "l" || e.key === "L") {
          reelToggleFav();
        } else if (e.key === "m" || e.key === "M") {
          $("btnReelMute").click();
        } else if (e.key === "f" || e.key === "F") {
          e.preventDefault();
          toggleReelsFullscreen();
        } else if (e.key === "z" || e.key === "Z") {
          e.preventDefault();
          toggleReelFit();
        } else if (e.key === "i" || e.key === "I") {
          e.preventDefault();
          rcHidden = !rcHidden;
          localStorage.setItem("vc_rc_hidden", rcHidden ? "1" : "0");
          applyCreatorCardPrefs();
        } else if (["1", "2", "3", "4", "5"].includes(e.key)) {
          reelSetRating(Number(e.key));
        }
        return;
      }

      // Video Wall Esc
      if (wall.open) {
        if (e.key === "Escape") closeVideoWall();
        return;
      }

      // Tournament shortcuts
      if (tour.open) {
        if (e.key === "Escape") {
          closeTournament();
        } else if (!$("tourArena").classList.contains("hidden")) {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            pickContender("left");
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            pickContender("right");
          }
        }
        return;
      }

      // Global shortcut S -> Immersive Reels (only when no modal open)
      const anyModalOpen =
        !$("playerModal").classList.contains("hidden") ||
        !$("blindboxModal").classList.contains("hidden") ||
        !$("settingsModal").classList.contains("hidden") ||
        !$("privacyVeil").classList.contains("hidden");

      if (!anyModalOpen && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        openReels("auto");
      }
    });

    // Reset enhancer cleanly whenever a new video loads in Screening Room
    mainVideo.addEventListener("loadedmetadata", () => {
      if (enhancer.zoom > 1.02) {
        enhancer.zoom = 1;
        enhancer.panX = 0;
        enhancer.panY = 0;
        applyEnhancer();
      }
    });

    // Expose V2 feature controllers for mobile.js & Android Back button handling
    window.VelvetFeatures = {
      openReels,
      closeReels,
      showCreatorsWall,
      isCreatorsWallActive: () => creatorsWallActive,
      openVideoWall,
      closeVideoWall,
      openTournament,
      closeTournament,
      isReelsOpen: () => reels.open,
      isWallOpen: () => wall.open,
      isTournamentOpen: () => tour.open,
      getReelsState: () => reels,
      playReelAt,
      reelToggleFav,
      toggleReelFit,
      setCreatorCardHidden: (hidden) => {
        rcHidden = !!hidden;
        localStorage.setItem("vc_rc_hidden", rcHidden ? "1" : "0");
        applyCreatorCardPrefs();
      },
      isCreatorCardHidden: () => rcHidden,
      closeDeleteModal,
    };

    // Initial LAN status sync
    loadLanStatus();
  });
})();
