/* ==========================================================================
   Velvet Cinema · Mobile Dual-Mode Controller (Portrait Douyin ↔ Landscape Desktop)
   & Android Native APK Bridge (MediaStore / Orientation / Back Navigation)
   ========================================================================== */

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function waitReady(cb) {
    if (window.VelvetApp && window.VelvetFeatures) return cb(window.VelvetApp, window.VelvetFeatures);
    setTimeout(() => waitReady(cb), 40);
  }

  waitReady((app, feat) => {
    const isAndroidApp = typeof window.VelvetAndroid !== "undefined" && window.VelvetAndroid !== null;
    if (isAndroidApp) {
      document.body.classList.add("is-android-app");
    }

    // Polish desktop-centric button labels on mobile viewports (no keyboard arrows / long wrap labels)
    function applyMobileFriendlyLabels() {
      const mobile = detectIsMobileViewport();
      if (!mobile) return;
      if ($("btnOpenExternal")) $("btnOpenExternal").textContent = "📲 其他播放器";
      if ($("btnTicketExternal")) $("btnTicketExternal").textContent = "📲 外部播放";
      if ($("btnTicketQueue")) $("btnTicketQueue").textContent = "➕ 加片单";
      if ($("btnPickLeft")) $("btnPickLeft").textContent = "👑 选这部晋级";
      if ($("btnPickRight")) $("btnPickRight").textContent = "👑 选这部晋级";
      if ($("btnQuickBookmark")) $("btnQuickBookmark").textContent = "⚡ 标高能";
    }

    // ------------------------------------------------------------------------
    // 1. Mobile & Orientation Dual-Mode Engine (Portrait ↔ Landscape)
    // ------------------------------------------------------------------------
    let orientationPref = localStorage.getItem("vc_orientation_pref") || "auto"; // auto | portrait | landscape
    let portraitAspectPref = localStorage.getItem("vc_portrait_aspect") || "auto"; // auto | 3-4 | 16-9
    let currentLayoutMode = "desktop"; // desktop | portrait | landscape

    function detectIsMobileViewport() {
      if (isAndroidApp) return true;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const coarse = window.matchMedia && window.matchMedia("(pointer: coarse)").matches;
      // Phones in portrait (w <= 820) or phones in landscape (h <= 540 and w <= 1024)
      if (w <= 820) return true;
      if (h <= 540 && w <= 1040) return true;
      if (coarse && Math.min(w, h) <= 640) return true;
      return false;
    }

    function applyPortraitAspect(aspect) {
      portraitAspectPref = aspect || "auto";
      localStorage.setItem("vc_portrait_aspect", portraitAspectPref);
      document.body.classList.remove("aspect-3-4", "aspect-16-9");
      if (portraitAspectPref === "3-4") document.body.classList.add("aspect-3-4");
      if (portraitAspectPref === "16-9") document.body.classList.add("aspect-16-9");
      $("portraitAspectPills")?.querySelectorAll(".mode-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.aspect === portraitAspectPref);
      });
    }

    function applyOrientationLockToAndroid(pref) {
      if (isAndroidApp && typeof window.VelvetAndroid.setOrientation === "function") {
        try {
          window.VelvetAndroid.setOrientation(pref);
        } catch {}
      } else if (screen.orientation && typeof screen.orientation.lock === "function") {
        if (pref === "portrait") screen.orientation.lock("portrait").catch(() => {});
        else if (pref === "landscape") screen.orientation.lock("landscape").catch(() => {});
        else if (typeof screen.orientation.unlock === "function") {
          try { screen.orientation.unlock(); } catch {}
        }
      }
    }

    function syncOrientationPills() {
      $("orientationModePills")?.querySelectorAll(".mode-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.ori === orientationPref);
      });
    }

    function updateLayoutMode() {
      const mobile = detectIsMobileViewport();
      document.body.classList.toggle("is-mobile-device", mobile);

      let nextMode = "desktop";
      if (mobile) {
        if (orientationPref === "portrait") {
          nextMode = "portrait";
        } else if (orientationPref === "landscape") {
          nextMode = "landscape";
        } else {
          nextMode = window.innerHeight >= window.innerWidth ? "portrait" : "landscape";
        }
      }

      const modeChanged = nextMode !== currentLayoutMode;
      currentLayoutMode = nextMode;

      document.body.classList.toggle("mode-portrait", nextMode === "portrait");
      document.body.classList.toggle("mode-landscape", nextMode === "landscape");

      // In portrait, sidebar starts collapsed (slide-over drawer); in landscape, desktop-style open!
      const appLayout = $("appLayout");
      if (modeChanged && appLayout) {
        if (nextMode === "portrait") {
          appLayout.classList.add("sidebar-collapsed");
          $("sidebarBackdrop")?.classList.add("hidden");
        } else if (nextMode === "landscape") {
          appLayout.classList.remove("sidebar-collapsed");
          $("sidebarBackdrop")?.classList.add("hidden");
        }
      }

      // In portrait Reels, keep creator card hidden by default so 9:16 video is unobstructed
      if (modeChanged && nextMode === "portrait" && feat.isReelsOpen()) {
        feat.setCreatorCardHidden(true);
      }

      // Multi-screen 2x2/3x2 Video Wall is landscape/desktop only; close cleanly when rotating to portrait
      if (modeChanged && nextMode === "portrait" && feat.isWallOpen()) {
        feat.closeVideoWall();
        app.toast("📺 多屏电视墙仅在横屏模式下可用");
      }

      // Update rotate button tooltip & icon clarity
      const rotBtn = $("btnRotateMode");
      if (rotBtn) {
        rotBtn.title = nextMode === "portrait" ? "切换横屏桌面模式" : "切换竖屏刷片模式";
      }

      // Sync Android fullscreen system bars (immersive in landscape or Reels)
      syncAndroidSystemBars();
    }

    function syncAndroidSystemBars() {
      if (!isAndroidApp || typeof window.VelvetAndroid.setImmersive !== "function") return;
      const shouldImmersive =
        feat.isReelsOpen() ||
        currentLayoutMode === "landscape" ||
        !$("playerModal").classList.contains("hidden");
      try {
        window.VelvetAndroid.setImmersive(shouldImmersive);
      } catch {}
    }

    function setOrientationPreference(pref, notify = true) {
      orientationPref = pref;
      localStorage.setItem("vc_orientation_pref", pref);
      syncOrientationPills();
      applyOrientationLockToAndroid(pref);
      updateLayoutMode();
      if (notify) {
        const labels = {
          auto: "🔄 已切换为自动随手机旋转",
          portrait: "📱 已切换为竖屏刷片模式",
          landscape: "🖥️ 已切换为横屏桌面观影模式",
        };
        app.toast(labels[pref] || "");
      }
    }

    function togglePortraitLandscape() {
      if (currentLayoutMode === "portrait") {
        setOrientationPreference("landscape");
      } else {
        setOrientationPreference("portrait");
      }
    }

    $("btnRotateMode")?.addEventListener("click", togglePortraitLandscape);
    $("btnPlayerRotate")?.addEventListener("click", togglePortraitLandscape);
    $("btnReelRotate")?.addEventListener("click", togglePortraitLandscape);

    $("orientationModePills")?.querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => setOrientationPreference(btn.dataset.ori || "auto"));
    });

    $("portraitAspectPills")?.querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyPortraitAspect(btn.dataset.aspect || "auto");
        app.toast("✨ 已切换竖屏封面比例");
      });
    });

    // Landscape Screening Room: toggle right journal pane for pure widescreen cinema
    $("btnToggleJournalPane")?.addEventListener("click", () => {
      const room = document.querySelector(".screening-room");
      if (!room) return;
      const collapsed = room.classList.toggle("journal-collapsed");
      $("btnToggleJournalPane").classList.toggle("active", !collapsed);
      app.showVideoToast(collapsed ? "🖥️ 已隐藏手账，全宽观影" : "📝 已展开观影手账");
    });

    window.addEventListener("resize", updateLayoutMode);
    window.addEventListener("orientationchange", () => setTimeout(updateLayoutMode, 120));

    // Apply saved preferences on boot
    applyPortraitAspect(portraitAspectPref);
    syncOrientationPills();
    if (orientationPref !== "auto") {
      applyOrientationLockToAndroid(orientationPref);
    }
    updateLayoutMode();
    applyMobileFriendlyLabels();

    // Keep body.creators-wall-open synced whenever Creators 4-panel wall toggles
    const origShowCreators = feat.showCreatorsWall;
    if (typeof origShowCreators === "function") {
      feat.showCreatorsWall = (show) => {
        origShowCreators(show);
        document.body.classList.toggle("creators-wall-open", !!show);
      };
    }
    const creatorsStageEl = $("creatorsStage");
    if (creatorsStageEl && typeof MutationObserver !== "undefined") {
      new MutationObserver(() => {
        document.body.classList.toggle("creators-wall-open", !creatorsStageEl.classList.contains("hidden"));
      }).observe(creatorsStageEl, { attributes: true, attributeFilter: ["class"] });
    }

    // ------------------------------------------------------------------------
    // 2. Mobile Slide-Over Sidebar Backdrop & Auto-Close on Selection
    // ------------------------------------------------------------------------
    const backdrop = $("sidebarBackdrop");
    const appLayout = $("appLayout");

    function syncSidebarBackdrop() {
      if (!backdrop || !appLayout) return;
      const isOpenPortrait = currentLayoutMode === "portrait" && !appLayout.classList.contains("sidebar-collapsed");
      backdrop.classList.toggle("hidden", !isOpenPortrait);
    }

    $("btnToggleSidebar")?.addEventListener("click", () => {
      setTimeout(syncSidebarBackdrop, 10);
    });
    backdrop?.addEventListener("click", () => {
      appLayout?.classList.add("sidebar-collapsed");
      backdrop.classList.add("hidden");
    });

    // Close portrait drawer cleanly after selecting any shelf, tag, or collection
    function autoClosePortraitSidebar() {
      if (currentLayoutMode === "portrait" && appLayout && !appLayout.classList.contains("sidebar-collapsed")) {
        appLayout.classList.add("sidebar-collapsed");
        backdrop?.classList.add("hidden");
      }
    }
    $("shelfNav")?.addEventListener("click", autoClosePortraitSidebar);
    $("collectionList")?.addEventListener("click", autoClosePortraitSidebar);
    $("sidebarTagList")?.addEventListener("click", autoClosePortraitSidebar);

    // ------------------------------------------------------------------------
    // 3. Portrait Quick Shelf Strip & Collapsible Filter Panel
    // ------------------------------------------------------------------------
    function syncMobileQuickPills() {
      $("mobileShelfPills")?.querySelectorAll(".mq-pill").forEach((b) => {
        b.classList.toggle("active", b.dataset.filter === app.state.filter && !feat.isCreatorsWallActive());
      });
    }

    $("mobileShelfPills")?.querySelectorAll(".mq-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (feat.isCreatorsWallActive()) feat.showCreatorsWall(false);
        app.state.filter = btn.dataset.filter || "all";
        app.state.page = 1;
        if (app.state.filter === "recent") {
          app.state.sort = "last_watched";
          if ($("sortSelect")) $("sortSelect").value = "last_watched";
        }
        app.syncShelfActive();
        syncMobileQuickPills();
        syncBottomNavActive("library");
        app.loadVideos(true);
      });
    });

    $("btnMobileToggleFilters")?.addEventListener("click", () => {
      const open = document.body.classList.toggle("portrait-filters-open");
      $("btnMobileToggleFilters").classList.toggle("active", open);
    });

    // Keep quick pills synced when desktop sidebar shelf is clicked
    $("shelfNav")?.addEventListener("click", () => setTimeout(syncMobileQuickPills, 20));
    $("btnBrandHome")?.addEventListener("click", () => {
      setTimeout(() => {
        syncMobileQuickPills();
        syncBottomNavActive("library");
      }, 20);
    });

    // ------------------------------------------------------------------------
    // 4. Portrait Bottom Navigation Bar & Pick Sheet
    // ------------------------------------------------------------------------
    function syncBottomNavActive(tab) {
      $("mobileBottomNav")?.querySelectorAll(".mbn-item").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tab);
      });
    }

    function openPickSheet() {
      $("mobilePickSheet")?.classList.remove("hidden");
    }
    function closePickSheet() {
      $("mobilePickSheet")?.classList.add("hidden");
    }

    $("mobileBottomNav")?.querySelectorAll(".mbn-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        closePickSheet();
        if (tab === "library") {
          if (feat.isCreatorsWallActive()) feat.showCreatorsWall(false);
          $("queueDrawer")?.classList.remove("open");
          syncBottomNavActive("library");
          document.querySelector(".main-stage")?.scrollTo({ top: 0, behavior: "smooth" });
        } else if (tab === "creators") {
          $("queueDrawer")?.classList.remove("open");
          feat.showCreatorsWall(true);
          syncBottomNavActive("creators");
        } else if (tab === "reels") {
          $("queueDrawer")?.classList.remove("open");
          if (currentLayoutMode === "portrait") {
            feat.setCreatorCardHidden(true);
          }
          feat.openReels("auto");
          syncAndroidSystemBars();
        } else if (tab === "pick") {
          openPickSheet();
        } else if (tab === "queue") {
          $("queueDrawer")?.classList.toggle("open");
        }
      });
    });

    $("btnClosePickSheet")?.addEventListener("click", closePickSheet);
    $("mobilePickSheet")?.addEventListener("click", (e) => {
      if (e.target === $("mobilePickSheet")) closePickSheet();
    });
    $("mobilePickSheet")?.querySelectorAll(".ms-card").forEach((card) => {
      card.addEventListener("click", () => {
        const act = card.dataset.pick;
        closePickSheet();
        if (act === "blindbox") app.openBlindbox("dusty", false);
        else if (act === "tournament") feat.openTournament();
        else if (act === "wall") feat.openVideoWall("auto");
        else if (act === "landscape") setOrientationPreference("landscape");
      });
    });

    $("btnBackToVideos")?.addEventListener("click", () => syncBottomNavActive("library"));

    // ------------------------------------------------------------------------
    // 5. Douyin-Style Touch Gestures for Reels (Swipe, Double-Tap Like, Long-Press 2x, Drag Seek)
    // ------------------------------------------------------------------------
    window.VelvetMobileReelsTouch = true;

    const reelsStage = $("reelsStage");
    const reelsVideo = $("reelsVideo");
    const heartBurst = $("reelsHeartBurst");
    const speedBadge = $("reelsSpeedBadge");

    let tStartX = 0;
    let tStartY = 0;
    let tStartTime = 0;
    let isSwiping = false;
    let isLongPress2x = false;
    let longPressTimer = null;
    let lastTapTime = 0;
    let singleTapTimer = null;

    function triggerHeartBurst() {
      if (!heartBurst) return;
      heartBurst.classList.add("hidden");
      void heartBurst.offsetWidth;
      heartBurst.classList.remove("hidden");
      clearTimeout(heartBurst._t);
      heartBurst._t = setTimeout(() => heartBurst.classList.add("hidden"), 700);
    }

    function endLongPress2x() {
      clearTimeout(longPressTimer);
      longPressTimer = null;
      if (isLongPress2x) {
        isLongPress2x = false;
        if (reelsVideo) reelsVideo.playbackRate = 1.0;
        speedBadge?.classList.add("hidden");
      }
    }

    if (reelsStage && reelsVideo) {
      reelsStage.addEventListener("touchstart", (e) => {
        if (!feat.isReelsOpen() || e.touches.length !== 1) return;
        const touch = e.touches[0];
        tStartX = touch.clientX;
        tStartY = touch.clientY;
        tStartTime = Date.now();
        isSwiping = false;
        isLongPress2x = false;

        // Long-press (> 380ms without moving) activates 2.0x fast-forward like Douyin
        clearTimeout(longPressTimer);
        longPressTimer = setTimeout(() => {
          if (!isSwiping && feat.isReelsOpen()) {
            isLongPress2x = true;
            reelsVideo.playbackRate = 2.0;
            if (reelsVideo.paused) reelsVideo.play().catch(() => {});
            speedBadge?.classList.remove("hidden");
          }
        }, 380);
      }, { passive: true });

      reelsStage.addEventListener("touchmove", (e) => {
        if (!feat.isReelsOpen() || e.touches.length !== 1) return;
        const touch = e.touches[0];
        const dx = touch.clientX - tStartX;
        const dy = touch.clientY - tStartY;

        if (Math.abs(dy) > 14 || Math.abs(dx) > 14) {
          clearTimeout(longPressTimer);
        }
        if (isLongPress2x) return;

        if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx)) {
          isSwiping = true;
          const clamped = Math.max(-140, Math.min(140, dy * 0.45));
          reelsVideo.style.transform = `translateY(${clamped}px)`;
        }
      }, { passive: true });

      reelsStage.addEventListener("touchend", (e) => {
        if (!feat.isReelsOpen()) return;
        window._vcLastTouchHandledAt = Date.now();

        if (isLongPress2x) {
          endLongPress2x();
          return;
        }
        clearTimeout(longPressTimer);

        const touch = e.changedTouches[0];
        const dx = touch.clientX - tStartX;
        const dy = tStartY - touch.clientY; // positive = swipe up (next)
        const elapsed = Date.now() - tStartTime;

        reelsVideo.style.transform = "";

        if (isSwiping && Math.abs(dy) > 54) {
          const rs = feat.getReelsState();
          if (dy > 0) feat.playReelAt(rs.index + 1);
          else feat.playReelAt(rs.index - 1);
          isSwiping = false;
          return;
        }
        isSwiping = false;

        // Tap detection (single tap = play/pause, double tap = favorite with heart burst!)
        if (Math.abs(dx) < 16 && Math.abs(dy) < 16 && elapsed < 320) {
          const now = Date.now();
          if (now - lastTapTime < 280) {
            clearTimeout(singleTapTimer);
            lastTapTime = 0;
            triggerHeartBurst();
            const rs = feat.getReelsState();
            const cur = rs.items[rs.index];
            if (cur && !cur.is_favorite) {
              feat.reelToggleFav();
            }
          } else {
            lastTapTime = now;
            singleTapTimer = setTimeout(() => {
              if (reelsVideo.paused) {
                reelsVideo.play().catch(() => {});
                $("reelsPauseBadge")?.classList.add("hidden");
              } else {
                reelsVideo.pause();
                $("reelsPauseBadge")?.classList.remove("hidden");
              }
            }, 260);
          }
        }
      }, { passive: true });

      reelsStage.addEventListener("touchcancel", () => {
        endLongPress2x();
        reelsVideo.style.transform = "";
        isSwiping = false;
      }, { passive: true });
    }

    // Touch-draggable seek bar in Reels
    const reelsProgressWrap = $("reelsProgressWrap");
    if (reelsProgressWrap && reelsVideo) {
      const seekFromTouch = (touch) => {
        if (!reelsVideo.duration) return;
        const rect = reelsProgressWrap.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
        reelsVideo.currentTime = reelsVideo.duration * ratio;
        const fill = $("reelsProgressFill");
        if (fill) fill.style.width = `${ratio * 100}%`;
      };
      reelsProgressWrap.addEventListener("touchstart", (e) => {
        if (e.touches[0]) seekFromTouch(e.touches[0]);
      }, { passive: true });
      reelsProgressWrap.addEventListener("touchmove", (e) => {
        if (e.touches[0]) seekFromTouch(e.touches[0]);
      }, { passive: true });
    }

    // Tap author badge in Reels bottom HUD to toggle creator info card in portrait
    $("reelsColBadge")?.addEventListener("click", (e) => {
      e.stopPropagation();
      feat.setCreatorCardHidden(!feat.isCreatorCardHidden());
    });

    // ------------------------------------------------------------------------
    // 5b. Reels Unified Clean Mode (Hide ALL Buttons/HUD) & Floating More Sheet
    // ------------------------------------------------------------------------
    let reelsCleanMode = false;

    function setReelsCleanMode(enabled, notify = false) {
      reelsCleanMode = !!enabled;
      $("reelsOverlay")?.classList.toggle("reels-clean-mode", reelsCleanMode);
      $("btnReelCleanRestore")?.classList.toggle("hidden", !reelsCleanMode);
      $("btnReelClean")?.classList.toggle("gold-active", reelsCleanMode);
      if (reelsCleanMode) {
        $("reelsMoreSheet")?.classList.add("hidden");
      }
      if (notify) {
        app.toast(reelsCleanMode ? "👁️ 已开启纯净刷片（点右下角小圆点恢复按钮）" : "已恢复刷片操作栏");
      }
    }

    function syncReelsMoreSheetLabels() {
      const rs = feat.getReelsState();
      if ($("rmLoopIcon")) $("rmLoopIcon").textContent = rs.loopSingle ? "🔁" : "⏭";
      if ($("rmLoopText")) $("rmLoopText").textContent = rs.loopSingle ? "单片循环" : "自动连播";
      if ($("rmMuteIcon")) $("rmMuteIcon").textContent = rs.muted ? "🔇" : "🔊";
      if ($("rmMuteText")) $("rmMuteText").textContent = rs.muted ? "已静音" : "有声音";
      if ($("rmFitText")) $("rmFitText").textContent = $("reelFitText")?.textContent === "铺满" ? "已铺满" : "完整比例";
    }

    $("btnReelClean")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setReelsCleanMode(!reelsCleanMode, true);
    });
    $("btnReelCleanRestore")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setReelsCleanMode(false, false);
    });

    $("btnReelMore")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const sheet = $("reelsMoreSheet");
      if (!sheet) return;
      const willOpen = sheet.classList.contains("hidden");
      if (willOpen) syncReelsMoreSheetLabels();
      sheet.classList.toggle("hidden", !willOpen);
    });

    $("reelsMoreSheet")?.querySelectorAll(".rm-item").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const act = btn.dataset.reelAct;
        $("reelsMoreSheet")?.classList.add("hidden");
        if (act === "fit") $("btnReelFit")?.click();
        else if (act === "rotate") togglePortraitLandscape();
        else if (act === "loop") $("btnReelLoop")?.click();
        else if (act === "mute") $("btnReelMute")?.click();
        else if (act === "queue") $("btnReelQueue")?.click();
        else if (act === "journal") $("btnReelJournal")?.click();
        else if (act === "creator") feat.setCreatorCardHidden(!feat.isCreatorCardHidden());
        else if (act === "delete") $("btnReelDelete")?.click();
      });
    });

    // Tapping or clicking video stage closes More Sheet if open
    const dismissReelsMore = () => {
      if (!$("reelsMoreSheet")?.classList.contains("hidden")) {
        $("reelsMoreSheet")?.classList.add("hidden");
      }
    };
    $("reelsStage")?.addEventListener("touchstart", dismissReelsMore, { passive: true });
    $("reelsStage")?.addEventListener("click", dismissReelsMore);

    // Keyboard C shortcut for Clean Mode in Reels
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (feat.isReelsOpen() && (e.key === "c" || e.key === "C")) {
        e.preventDefault();
        setReelsCleanMode(!reelsCleanMode, true);
      }
    });

    // Reset Clean Mode & More Sheet whenever Reels closes
    $("btnCloseReels")?.addEventListener("click", () => {
      setReelsCleanMode(false, false);
      $("reelsMoreSheet")?.classList.add("hidden");
    });

    // Sync immersive bars whenever Reels / Player opens or closes
    ["btnOpenReels", "btnHeroReels", "btnScopedReels", "btnCloseReels", "btnClosePlayer"].forEach((id) => {
      $(id)?.addEventListener("click", () => setTimeout(syncAndroidSystemBars, 80));
    });

    // ------------------------------------------------------------------------
    // 6. Android Native MediaStore Library, Permission & Folder Filter Manager
    // ------------------------------------------------------------------------
    async function loadAndroidFolders() {
      if (!isAndroidApp) return;
      try {
        const res = await app.api("/api/android/folders");
        const list = res.folders || [];
        const excluded = new Set(res.excluded_folders || []);
        const wrap = $("androidFolderList");
        if (!wrap) return;
        if (!list.length) {
          wrap.innerHTML = `<div class="mini-muted">暂未发现手机本地视频文件夹，请先授权并点击「重新扫描手机视频」。</div>`;
          return;
        }
        wrap.innerHTML = list
          .map((f) => {
            const checked = !excluded.has(f.folder_raw) ? "checked" : "";
            return `
            <label class="af-item">
              <span class="af-item-left">
                <input type="checkbox" class="af-chk" value="${app.escHtml(f.folder_raw)}" ${checked} />
                <span class="af-item-name" title="${app.escHtml(f.folder_raw)}">📁 ${app.escHtml(f.folder_raw)}</span>
              </span>
              <span class="af-item-count">${f.video_count} 部</span>
            </label>`;
          })
          .join("");
      } catch {}
    }

    function updateAndroidPermBanner(stats) {
      if (!isAndroidApp) return;
      const hasPerm = typeof window.VelvetAndroid.hasMediaPermission === "function"
        ? window.VelvetAndroid.hasMediaPermission()
        : true;
      $("androidPermCard")?.classList.toggle("hidden", !!hasPerm);
      if (stats && stats.scan && stats.scan.last_scan_at && $("androidScanHint")) {
        $("androidScanHint").textContent =
          `上次扫描：${stats.scan.last_scan_at}（手机共发现 ${stats.scan.total} 部视频，耗时 ${stats.scan.elapsed_ms}ms）`;
      }
    }

    $("btnAndroidPermMain")?.addEventListener("click", () => {
      if (isAndroidApp && typeof window.VelvetAndroid.requestMediaPermission === "function") {
        window.VelvetAndroid.requestMediaPermission();
      }
    });
    $("btnAndroidPermSettings")?.addEventListener("click", () => {
      if (isAndroidApp && typeof window.VelvetAndroid.requestMediaPermission === "function") {
        window.VelvetAndroid.requestMediaPermission();
      }
    });
    $("btnAndroidRescan")?.addEventListener("click", async () => {
      app.toast("📱 正在检索手机本地视频…");
      try {
        const res = await app.api("/api/scan", { method: "POST" });
        if (!res.ok) throw new Error(res.error || "扫描失败");
        app.toast(`✨ 扫描完成：共 ${res.total} 部手机视频（新增 ${res.added}）`);
        await app.refreshAll();
        await loadAndroidFolders();
      } catch (e) {
        app.toast(e.message);
      }
    });
    $("btnFoldersAll")?.addEventListener("click", () => {
      $("androidFolderList")?.querySelectorAll(".af-chk").forEach((c) => (c.checked = true));
    });
    $("btnFoldersSave")?.addEventListener("click", async () => {
      const excluded = [];
      $("androidFolderList")?.querySelectorAll(".af-chk").forEach((c) => {
        if (!c.checked) excluded.push(c.value);
      });
      try {
        await app.api("/api/android/folders", {
          method: "POST",
          body: JSON.stringify({ excluded_folders: excluded }),
        });
        app.toast("📂 已更新手机文件夹收录范围，正在同步…");
        await app.api("/api/scan", { method: "POST" });
        await app.refreshAll();
        await loadAndroidFolders();
      } catch (e) {
        app.toast(e.message);
      }
    });

    $("btnOpenSettings")?.addEventListener("click", () => {
      if (isAndroidApp) loadAndroidFolders();
    });

    // ------------------------------------------------------------------------
    // 7. Android Native Callbacks (Permission Result & Hardware Back Button)
    // ------------------------------------------------------------------------
    window.VelvetMobile = {
      onStatsLoaded(stats) {
        updateAndroidPermBanner(stats);
      },
      async onAndroidPermissionResult(granted) {
        updateAndroidPermBanner(app.state.stats);
        if (granted) {
          app.toast("✅ 已获得手机视频权限，正在自动扫描片库…");
          try {
            const res = await app.api("/api/scan", { method: "POST" });
            if (res.ok) {
              app.toast(`🎬 发现 ${res.total} 部手机视频，欢迎入场！`);
              await app.refreshAll();
              await loadAndroidFolders();
            }
          } catch (e) {
            app.toast(e.message);
          }
        } else {
          app.toast("⚠️ 未授予视频读取权限，可在系统设置中开启", 3800);
        }
      },
      // Called by Android MainActivity.onBackPressed() — returns true if handled in web UI
      handleBackPress() {
        if (!$("privacyVeil")?.classList.contains("hidden")) {
          app.togglePrivacyVeil(false);
          return true;
        }
        if (!$("deleteConfirmModal")?.classList.contains("hidden")) {
          feat.closeDeleteModal();
          return true;
        }
        if (!$("mobilePickSheet")?.classList.contains("hidden")) {
          closePickSheet();
          return true;
        }
        if (!$("reelsMoreSheet")?.classList.contains("hidden")) {
          $("reelsMoreSheet").classList.add("hidden");
          return true;
        }
        if (feat.isReelsOpen() && reelsCleanMode) {
          setReelsCleanMode(false, false);
          return true;
        }
        if (feat.isReelsOpen()) {
          feat.closeReels();
          setReelsCleanMode(false, false);
          syncAndroidSystemBars();
          return true;
        }
        if (!$("playerModal")?.classList.contains("hidden")) {
          app.closePlayer();
          syncAndroidSystemBars();
          return true;
        }
        if (feat.isWallOpen()) {
          feat.closeVideoWall();
          return true;
        }
        if (feat.isTournamentOpen()) {
          feat.closeTournament();
          return true;
        }
        if (!$("blindboxModal")?.classList.contains("hidden")) {
          $("blindboxModal").classList.add("hidden");
          return true;
        }
        if (!$("settingsModal")?.classList.contains("hidden")) {
          $("settingsModal").classList.add("hidden");
          return true;
        }
        if ($("queueDrawer")?.classList.contains("open")) {
          $("queueDrawer").classList.remove("open");
          return true;
        }
        if (currentLayoutMode === "portrait" && appLayout && !appLayout.classList.contains("sidebar-collapsed")) {
          appLayout.classList.add("sidebar-collapsed");
          backdrop?.classList.add("hidden");
          return true;
        }
        if (feat.isCreatorsWallActive()) {
          feat.showCreatorsWall(false);
          syncBottomNavActive("library");
          return true;
        }
        return false; // Let Android exit/background the app
      },
    };

    // Initial check for Android permission banner
    if (isAndroidApp) {
      updateAndroidPermBanner(app.state.stats);
    }
  });
})();
