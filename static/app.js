/* ==========================================================================
   Velvet Cinema · 午夜私人放映厅 Frontend Controller
   ========================================================================== */

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // ------------------------------------------------------------------------
  // Application State
  // ------------------------------------------------------------------------
  const state = {
    filter: "all",
    collection: "",
    month: "",
    dateRange: "",
    dateFrom: "",
    dateTo: "",
    tag: "",
    q: "",
    sort: "folder",
    seed: Math.floor(Math.random() * 1000000),
    page: 1,
    pageSize: 36,
    totalPages: 1,
    totalItems: 0,
    items: [],
    collections: [],
    tags: [],
    stats: null,
    hoverPreview: true,
    compact: false,
    ambientDim: false,
    queue: loadQueue(),
    currentVideo: null,
    currentWatchRecorded: false,
    blindboxMode: "dusty",
    blindboxHistory: [],
    blindboxTicket: null,
    prewarmPollTimer: null,
  };

  function loadQueue() {
    try {
      const raw = localStorage.getItem("velvet_cinema_queue");
      const arr = JSON.parse(raw || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveQueue() {
    localStorage.setItem("velvet_cinema_queue", JSON.stringify(state.queue));
    renderQueue();
  }

  // ------------------------------------------------------------------------
  // Utilities
  // ------------------------------------------------------------------------
  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    if (!res.ok) {
      let msg = `请求失败 (${res.status})`;
      try {
        const err = await res.json();
        if (err && err.error) msg = err.error;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  function fmtDuration(sec) {
    const s = Math.floor(Number(sec) || 0);
    if (s <= 0) return "";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
  }

  function fmtBytes(bytes) {
    const b = Number(bytes) || 0;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function fmtRelativeDate(iso) {
    if (!iso) return "从未看过";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return iso;
    const diffMs = Date.now() - dt.getTime();
    const mins = Math.floor(diffMs / 60000);
    if (mins < 2) return "刚刚";
    if (mins < 60) return `${mins} 分钟前`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} 小时前`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days} 天前`;
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
  }

  function escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg, duration = 2400) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    $("toastContainer").appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function getGreeting() {
    const h = new Date().getHours();
    if (h >= 22 || h < 5) return "午夜场正在营业，今夜想看哪一幕？";
    if (h >= 18) return "晚风微醺，挑一部影片放松片刻";
    if (h >= 12) return "午后私人专场，随时为你拉起幕布";
    return "早安，私人放映厅已为你点亮暖灯";
  }

  function thumbUrl(v) {
    return `/api/thumb/${v.id}?v=${v.thumb_version || 1}`;
  }

  // ------------------------------------------------------------------------
  // Data Loading
  // ------------------------------------------------------------------------
  async function loadStats() {
    const s = await api("/api/stats");
    state.stats = s;
    $("cntAll").textContent = s.total_videos || 0;
    $("cntUnwatched").textContent = s.unwatched_videos || 0;
    $("cntFavorites").textContent = s.favorite_videos || 0;
    $("cntRated").textContent = s.high_rated_videos || 0;
    $("cntJournal").textContent = s.journal_videos || 0;

    $("heroGreeting").textContent = getGreeting();
    const totalGB = ((s.total_size_bytes || 0) / (1024 ** 3)).toFixed(1);
    $("heroStats").textContent =
      `片库共 ${s.total_videos} 部藏片（${totalGB} GB）· ${s.total_collections} 个作者合集 · 已拆封 ${s.watched_videos} 部 · 累计放映 ${s.total_plays} 场`;

    renderRecentStrip(s.recent || []);
    renderMonthOptions(s.months || []);
    updatePrewarmUI(s.prewarm, s.cached_thumbs, s.total_videos);

    if (s.scan && s.scan.last_scan_at) {
      $("scanInfoText").textContent =
        `上次扫描：${s.scan.last_scan_at}（共 ${s.scan.total} 部，耗时 ${s.scan.elapsed_ms}ms）`;
    }
    if (s.media_root) {
      $("inputMediaRoot").value = s.media_root;
    } else if (s.platform !== "android" && (s.total_videos || 0) === 0 && !state._firstRunPrompted) {
      state._firstRunPrompted = true;
      $("settingsModal").classList.remove("hidden");
      toast("👋 欢迎！请先填写你存放视频的文件夹路径并点击「保存并扫描」", 5000);
    }
    window.VelvetMobile?.onStatsLoaded?.(s);
  }

  async function loadTags() {
    const data = await api("/api/tags");
    state.tags = data.tags || [];
    renderSidebarTags();
    if (state.currentVideo) {
      renderJournalTags();
    }
  }

  async function loadCollections() {
    const sort = $("collectionSort").value || "code";
    const data = await api(`/api/collections?sort=${encodeURIComponent(sort)}`);
    state.collections = data.collections || [];
    $("collectionTotal").textContent = state.collections.length;
    const cntCreators = $("cntCreators");
    if (cntCreators) cntCreators.textContent = state.collections.length;
    renderCollections();
  }

  async function loadVideos(resetScroll = false) {
    const params = new URLSearchParams({
      filter: state.filter,
      sort: state.sort,
      page: String(state.page),
      page_size: String(state.pageSize),
    });
    if (state.collection) params.set("collection", state.collection);
    if (state.month) params.set("month", state.month);
    if (state.dateRange) params.set("date_range", state.dateRange);
    if (state.dateFrom) params.set("date_from", state.dateFrom);
    if (state.dateTo) params.set("date_to", state.dateTo);
    if (state.tag) params.set("tag", state.tag);
    if (state.q) params.set("q", state.q);
    if (state.sort === "random") params.set("seed", String(state.seed));

    const data = await api(`/api/videos?${params.toString()}`);
    state.items = data.items || [];
    state.totalItems = data.total || 0;
    state.totalPages = data.total_pages || 1;
    state.page = data.page || 1;

    renderStageHeader();
    renderVideoGrid();
    renderPagination();

    if (resetScroll) {
      document.querySelector(".main-stage").scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  // ------------------------------------------------------------------------
  // Rendering: Sidebar & Hero & Recent
  // ------------------------------------------------------------------------
  function renderSidebarTags() {
    const wrap = $("sidebarTagList");
    wrap.innerHTML = state.tags
      .map(
        (t) => `
      <button class="tag-pill ${String(state.tag) === String(t.id) ? "active" : ""}" data-tag-id="${t.id}">
        <span class="tag-dot" style="background:${escHtml(t.color)}"></span>
        <span>${escHtml(t.name)}</span>
        ${t.count ? `<span style="opacity:.55;font-size:10.5px">${t.count}</span>` : ""}
      </button>`
      )
      .join("");

    wrap.querySelectorAll(".tag-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.tagId;
        state.tag = state.tag === tid ? "" : tid;
        state.page = 1;
        renderSidebarTags();
        loadVideos(true);
      });
    });
  }

  function renderCollections() {
    const kw = ($("collectionSearch").value || "").trim().toLowerCase();
    const list = state.collections.filter((c) => {
      if (!kw) return true;
      return (
        c.collection_name.toLowerCase().includes(kw) ||
        c.folder_raw.toLowerCase().includes(kw)
      );
    });

    const container = $("collectionList");
    container.innerHTML = list
      .map((c) => {
        const pct = c.video_count ? Math.round((c.watched_count / c.video_count) * 100) : 0;
        const active = state.collection === c.folder_raw ? "active" : "";
        return `
        <button class="col-item ${active}" data-folder="${escHtml(c.folder_raw)}" title="${escHtml(c.folder_raw)}（已看 ${c.watched_count}/${c.video_count}）">
          <div class="col-row">
            ${c.folder_code ? `<span class="col-code">${escHtml(c.folder_code)}</span>` : ""}
            <span class="col-name">${escHtml(c.collection_name)}</span>
            <span class="col-count">${c.video_count}</span>
          </div>
          <div class="col-progress"><div class="col-progress-fill" style="width:${pct}%"></div></div>
        </button>`;
      })
      .join("");

    container.querySelectorAll(".col-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const folder = btn.dataset.folder;
        state.collection = state.collection === folder ? "" : folder;
        state.page = 1;
        renderCollections();
        loadVideos(true);
      });
    });
  }

  function renderRecentStrip(recent) {
    const strip = $("recentStrip");
    const showHero = state.filter === "all" && !state.collection && !state.tag && !state.q;
    if (!recent.length || !showHero) {
      strip.classList.add("hidden");
      return;
    }
    strip.classList.remove("hidden");
    $("recentStripRow").innerHTML = recent
      .map(
        (v) => `
      <div class="recent-mini-card" data-vid="${v.id}">
        <img src="${thumbUrl(v)}" loading="lazy" alt="" />
        <div class="recent-mini-meta">
          <div class="recent-mini-title">${escHtml(v.title)}</div>
          <div class="recent-mini-sub">${escHtml(v.collection_name)} · ${fmtRelativeDate(v.last_watched_at)}</div>
        </div>
      </div>`
      )
      .join("");

    $("recentStripRow").querySelectorAll(".recent-mini-card").forEach((el) => {
      el.addEventListener("click", () => openPlayer(Number(el.dataset.vid)));
    });
  }

  function renderMonthOptions(months) {
    const sel = $("monthSelect");
    if (!sel) return;
    const prev = state.month || "";
    const opts = [`<option value="">按具体月份…</option>`];
    for (const m of months) {
      const [y, mo] = String(m.month || "").split("-");
      const label = y && mo ? `${y}年${mo}月 (${m.count}部)` : `${m.month} (${m.count}部)`;
      opts.push(`<option value="${escHtml(m.month)}" ${m.month === prev ? "selected" : ""}>${escHtml(label)}</option>`);
    }
    sel.innerHTML = opts.join("");
  }

  function syncDateFilterUI() {
    $("dateRangePills")?.querySelectorAll(".date-pill").forEach((b) => {
      const isAll = b.dataset.range === "";
      const noTimeFilter = !state.dateRange && !state.month && !state.dateFrom && !state.dateTo;
      b.classList.toggle("active", isAll ? noTimeFilter : b.dataset.range === state.dateRange);
    });
    if ($("monthSelect")) $("monthSelect").value = state.month || "";
    if ($("inputDateFrom")) $("inputDateFrom").value = state.dateFrom || "";
    if ($("inputDateTo")) $("inputDateTo").value = state.dateTo || "";
    $("btnClearDateCustom")?.classList.toggle("hidden", !state.dateFrom && !state.dateTo);
  }

  function renderStageHeader() {
    const shelfLabels = {
      all: "全部藏片",
      unwatched: "尘封未看",
      dusty: "久别待重温",
      favorites: "私藏心头好",
      rated: "高分佳作",
      journal: "观影手账",
      recent: "最近放映",
    };
    const rangeLabels = {
      "1d": "最近 1 天",
      "7d": "最近 1 周",
      "30d": "最近 1 个月",
      "90d": "最近 3 个月",
      "365d": "最近 1 年",
    };

    const hasDate = !!(state.month || state.dateRange || state.dateFrom || state.dateTo);
    const isHome = state.filter === "all" && !state.collection && !hasDate && !state.tag && !state.q && state.page === 1;
    $("heroLounge").classList.toggle("hidden", !isHome);
    if (state.stats) renderRecentStrip(state.stats.recent || []);

    let title = shelfLabels[state.filter] || "全部藏片";
    if (state.collection) {
      const col = state.collections.find((c) => c.folder_raw === state.collection);
      title = col ? (col.folder_code ? `${col.folder_code} · ${col.collection_name}` : col.collection_name) : state.collection;
    }
    if (state.dateRange && rangeLabels[state.dateRange]) {
      title += ` · ${rangeLabels[state.dateRange]}`;
    } else if (state.month) {
      const [y, mo] = state.month.split("-");
      title += ` · ${y}年${mo}月入库`;
    } else if (state.dateFrom || state.dateTo) {
      const fromTxt = state.dateFrom || "最早";
      const toTxt = state.dateTo || "今天";
      title += ` · ${fromTxt} 至 ${toTxt}`;
    }
    if (state.tag) {
      const t = state.tags.find((x) => String(x.id) === String(state.tag));
      if (t) title += ` · #${t.name}`;
    }
    if (state.q) {
      title = `搜索 “${state.q}”`;
    }

    $("stageTitle").textContent = title;
    $("stageSub").textContent = `共 ${state.totalItems} 部影片 · 第 ${state.page}/${state.totalPages} 页`;

    const hasFilters = state.filter !== "all" || !!state.collection || hasDate || !!state.tag || !!state.q;
    $("btnClearFilters").classList.toggle("hidden", !hasFilters);
    syncDateFilterUI();
  }

  // ------------------------------------------------------------------------
  // Rendering: Poster Grid with Lazy Thumbnails & Hover Live Preview
  // ------------------------------------------------------------------------
  let thumbObserver = null;

  function setupThumbObserver() {
    if (thumbObserver) thumbObserver.disconnect();
    thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const img = entry.target;
            const src = img.dataset.src;
            if (src && !img.src) {
              img.src = src;
            }
            thumbObserver.unobserve(img);
          }
        }
      },
      { rootMargin: "260px 0px" }
    );
  }

  function renderVideoGrid() {
    const grid = $("videoGrid");
    grid.classList.toggle("compact", state.compact);

    if (!state.items.length) {
      grid.innerHTML = "";
      $("emptyState").classList.remove("hidden");
      return;
    }
    $("emptyState").classList.add("hidden");
    setupThumbObserver();

    grid.innerHTML = state.items
      .map((v) => {
        const dur = fmtDuration(v.duration);
        const stars = v.rating > 0 ? "★".repeat(v.rating) : "";
        const statusHtml =
          v.watched_count === 0
            ? `<span class="card-status-pill unwatched">✦ 未拆封</span>`
            : `<span class="card-status-pill">✓ 看过 ${v.watched_count} 次</span>`;
        const extraIcons =
          (v.note ? " 📝" : "") + (v.bookmark_count > 0 ? ` ⚡${v.bookmark_count}` : "");
        const tagHtml = (v.tags || [])
          .slice(0, 3)
          .map((t) => `<span class="card-tag-mini">${escHtml(t.name)}</span>`)
          .join("");
        const colLabel = v.folder_code ? `${v.folder_code} · ${v.collection_name}` : v.collection_name;
        const aspect = v.width && v.height ? (v.height > v.width ? "portrait" : "landscape") : "unknown";

        return `
        <article class="video-card" data-vid="${v.id}" data-duration="${v.duration || 0}" data-aspect="${aspect}">
          <div class="card-media">
            <img class="card-thumb" data-src="${thumbUrl(v)}" alt="${escHtml(v.title)}" />
            <video class="card-preview-video" muted playsinline loop preload="none"></video>
            <div class="card-vignette"></div>

            <div class="card-top-badges">
              <span class="card-col-pill" title="${escHtml(v.folder_raw)}">${escHtml(colLabel)}</span>
              <div class="card-top-right">
                <button class="card-fav-btn ${v.is_favorite ? "active" : ""}" data-action="fav" title="收藏">
                  ${v.is_favorite ? "♥" : "♡"}
                </button>
              </div>
            </div>

            <div class="card-bottom-overlay">
              <div class="card-quick-actions">
                <button class="card-mini-btn" data-action="queue" title="加入今晚片单">+ 片单</button>
              </div>
              <span class="card-duration">${dur || fmtBytes(v.size_bytes)}</span>
            </div>

            <div class="card-scrub-bar"><div class="card-scrub-fill"></div></div>
          </div>

          <div class="card-body">
            <div class="card-title" title="${escHtml(v.title)}">${escHtml(v.title)}</div>
            ${tagHtml ? `<div class="card-tags-row">${tagHtml}</div>` : ""}
            <div class="card-meta-row">
              <span>${statusHtml}${extraIcons}</span>
              <span class="card-date-and-stars">
                ${v.placed_date ? `<span class="card-placed-date" title="放入文件夹时间：${escHtml(v.placed_at || v.placed_date)}">${escHtml(v.placed_date)}</span>` : ""}
                ${stars ? `<span class="card-stars">${stars}</span>` : ""}
              </span>
            </div>
          </div>
        </article>`;
      })
      .join("");

    const isTouchOnly = window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
    grid.querySelectorAll(".video-card").forEach((card) => {
      const vidId = Number(card.dataset.vid);
      const img = card.querySelector(".card-thumb");
      img.addEventListener("load", () => img.classList.add("loaded"));
      thumbObserver.observe(img);

      // Click handlers
      card.addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (btn) {
          e.stopPropagation();
          const act = btn.dataset.action;
          if (act === "fav") toggleQuickFav(vidId, btn);
          if (act === "queue") addToQueueById(vidId);
          return;
        }
        openPlayer(vidId);
      });

      // Hover live preview & horizontal scrub (desktop pointer only)
      if (!isTouchOnly) {
        attachHoverPreview(card, vidId);
      }
    });
  }

  function attachHoverPreview(card, vidId) {
    let hoverTimer = null;
    const media = card.querySelector(".card-media");
    const vidEl = card.querySelector(".card-preview-video");
    const scrubBar = card.querySelector(".card-scrub-bar");
    const scrubFill = card.querySelector(".card-scrub-fill");
    let previewActive = false;

    const stopPreview = () => {
      if (hoverTimer) {
        clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      if (previewActive) {
        previewActive = false;
        vidEl.classList.remove("playing");
        scrubBar.classList.remove("visible");
        try {
          vidEl.pause();
          vidEl.removeAttribute("src");
          vidEl.load();
        } catch {}
      }
    };

    media.addEventListener("mouseenter", () => {
      if (!state.hoverPreview) return;
      hoverTimer = setTimeout(() => {
        previewActive = true;
        vidEl.src = `/api/stream/${vidId}`;
        vidEl.onloadedmetadata = () => {
          if (!previewActive) return;
          const d = vidEl.duration || 0;
          if (d > 4) {
            vidEl.currentTime = Math.min(d * 0.18, 20);
          }
          vidEl.play().then(() => {
            if (previewActive) {
              vidEl.classList.add("playing");
              scrubBar.classList.add("visible");
            }
          }).catch(() => {});
        };
        vidEl.ontimeupdate = () => {
          if (vidEl.duration > 0) {
            scrubFill.style.width = `${Math.min(100, (vidEl.currentTime / vidEl.duration) * 100)}%`;
          }
        };
      }, 420);
    });

    media.addEventListener("mousemove", (e) => {
      if (!previewActive || !vidEl.duration || vidEl.readyState < 2) return;
      const rect = media.getBoundingClientRect();
      const ratio = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
      scrubFill.style.width = `${ratio * 100}%`;
      if (Math.abs(vidEl.currentTime - vidEl.duration * ratio) > 1.2) {
        vidEl.currentTime = vidEl.duration * ratio;
      }
    });

    media.addEventListener("mouseleave", stopPreview);
  }

  async function toggleQuickFav(vidId, btn) {
    const item = state.items.find((x) => x.id === vidId);
    const nextFav = item ? !item.is_favorite : !btn.classList.contains("active");
    try {
      const res = await api(`/api/videos/${vidId}`, {
        method: "PATCH",
        body: JSON.stringify({ is_favorite: nextFav }),
      });
      if (item && res.video) Object.assign(item, res.video);
      btn.classList.toggle("active", nextFav);
      btn.textContent = nextFav ? "♥" : "♡";
      toast(nextFav ? "❤️ 已收入私藏心头好" : "已取消收藏");
      loadStats();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderPagination() {
    const nav = $("pagination");
    if (state.totalPages <= 1) {
      nav.innerHTML = "";
      return;
    }

    const p = state.page;
    const tp = state.totalPages;
    const pages = new Set([1, tp, p - 2, p - 1, p, p + 1, p + 2].filter((x) => x >= 1 && x <= tp));
    const sorted = [...pages].sort((a, b) => a - b);

    let html = `<button class="page-btn" data-p="${p - 1}" ${p <= 1 ? "disabled" : ""}>← 上一页</button>`;
    let prev = 0;
    for (const num of sorted) {
      if (prev && num - prev > 1) html += `<span class="page-info">…</span>`;
      html += `<button class="page-btn ${num === p ? "active" : ""}" data-p="${num}">${num}</button>`;
      prev = num;
    }
    html += `<button class="page-btn" data-p="${p + 1}" ${p >= tp ? "disabled" : ""}>下一页 →</button>`;
    nav.innerHTML = html;

    nav.querySelectorAll(".page-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = Number(btn.dataset.p);
        if (target >= 1 && target <= tp && target !== state.page) {
          state.page = target;
          loadVideos(true);
        }
      });
    });
  }

  // ------------------------------------------------------------------------
  // Tonight's Queue Drawer
  // ------------------------------------------------------------------------
  function addToQueueById(vidId) {
    const item = state.items.find((x) => x.id === vidId) || state.currentVideo || (state.blindboxTicket && state.blindboxTicket.video);
    if (!item || item.id !== vidId) {
      api(`/api/videos/${vidId}`).then((v) => pushToQueue(v));
      return;
    }
    pushToQueue(item);
  }

  function pushToQueue(v) {
    if (state.queue.some((x) => x.id === v.id)) {
      toast("这部影片已经在今晚片单里啦");
      return;
    }
    state.queue.push({
      id: v.id,
      title: v.title,
      collection_name: v.collection_name,
      thumb_version: v.thumb_version || 1,
    });
    saveQueue();
    toast(`🎞️ 已加入今晚片单（共 ${state.queue.length} 部）`);
  }

  function renderQueue() {
    const badge = $("queueBadge");
    badge.textContent = state.queue.length;
    badge.classList.toggle("hidden", state.queue.length === 0);
    const mBadge = $("mobileQueueBadge");
    if (mBadge) {
      mBadge.textContent = state.queue.length;
      mBadge.classList.toggle("hidden", state.queue.length === 0);
    }

    const list = $("queueList");
    if (!state.queue.length) {
      list.innerHTML = `<div class="empty-state" style="padding:40px 12px"><div class="empty-icon">🎞️</div><div class="empty-desc">今晚片单还是空的<br/>在封面墙或盲盒里点「+ 片单」即可排片</div></div>`;
      return;
    }

    list.innerHTML = state.queue
      .map(
        (v, idx) => `
      <div class="queue-item" data-vid="${v.id}">
        <img src="${thumbUrl(v)}" alt="" />
        <div class="queue-item-info">
          <div class="queue-item-title">${idx + 1}. ${escHtml(v.title)}</div>
          <div class="queue-item-col">${escHtml(v.collection_name)}</div>
        </div>
        <button class="queue-remove" data-remove-idx="${idx}" title="移出片单">×</button>
      </div>`
      )
      .join("");

    list.querySelectorAll(".queue-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        const rm = e.target.closest(".queue-remove");
        if (rm) {
          e.stopPropagation();
          state.queue.splice(Number(rm.dataset.removeIdx), 1);
          saveQueue();
          return;
        }
        $("queueDrawer").classList.remove("open");
        openPlayer(Number(el.dataset.vid));
      });
    });
  }

  // ------------------------------------------------------------------------
  // Blind-Box Vintage Cinema Ticket
  // ------------------------------------------------------------------------
  function getActiveScopeInfo() {
    const rangeLabels = {
      "1d": "最近1天",
      "7d": "最近1周",
      "30d": "最近1月",
      "90d": "最近3月",
      "365d": "最近1年",
    };
    const parts = [];
    const payload = {};
    if (state.collection) {
      const col = state.collections.find((c) => c.folder_raw === state.collection);
      parts.push(col ? col.collection_name : state.collection);
      payload.collection = state.collection;
    }
    if (state.dateRange) {
      parts.push(rangeLabels[state.dateRange] || state.dateRange);
      payload.date_range = state.dateRange;
    } else if (state.month) {
      parts.push(state.month);
      payload.month = state.month;
    } else if (state.dateFrom || state.dateTo) {
      parts.push(`${state.dateFrom || "最早"}~${state.dateTo || "今天"}`);
      if (state.dateFrom) payload.date_from = state.dateFrom;
      if (state.dateTo) payload.date_to = state.dateTo;
    }
    if (state.tag) {
      const tag = state.tags.find((t) => String(t.id) === String(state.tag));
      if (tag) parts.push(`#${tag.name}`);
      payload.tag = state.tag;
    }
    if (state.q) {
      parts.push(`“${state.q}”`);
      payload.q = state.q;
    }
    if (state.filter && state.filter !== "all") {
      payload.filter = state.filter;
    }
    return {
      hasScope: Object.keys(payload).length > 0,
      label: parts.join(" · ") || (state.filter !== "all" ? "当前片单" : ""),
      payload,
    };
  }

  function openBlindbox(mode = state.blindboxMode, scoped = false) {
    state.blindboxMode = mode;
    $("blindboxModal").classList.remove("hidden");

    const sc = getActiveScopeInfo();
    $("blindboxScopeWrap").classList.toggle("hidden", !sc.hasScope);
    $("chkBlindboxScoped").checked = (scoped || sc.hasScope) && sc.hasScope;
    if (sc.hasScope) {
      $("blindboxScopeLabel").textContent = `仅在「${sc.label}」范围内抽取`;
    }

    $("blindboxModes").querySelectorAll(".mode-pill").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === mode);
    });

    drawBlindboxTicket();
  }

  async function drawBlindboxTicket() {
    $("reelStage").classList.remove("hidden");
    $("ticketWrap").classList.add("hidden");
    $("cinemaTicket").classList.remove("tearing");

    const scoped = $("chkBlindboxScoped").checked;
    const payload = {
      mode: state.blindboxMode,
      exclude_ids: state.blindboxHistory.slice(-20),
    };
    if (scoped) {
      Object.assign(payload, getActiveScopeInfo().payload);
    }

    const minDelay = new Promise((r) => setTimeout(r, 620));
    try {
      const [res] = await Promise.all([
        api("/api/blindbox", { method: "POST", body: JSON.stringify(payload) }),
        minDelay,
      ]);
      if (!res.ok || !res.ticket) {
        toast(res.error || "没有抽到合适的影片");
        $("blindboxModal").classList.add("hidden");
        return;
      }

      const tk = res.ticket;
      const v = tk.video;
      state.blindboxTicket = tk;
      state.blindboxHistory.push(v.id);

      $("ticketNo").textContent = tk.ticket_no;
      $("ticketRibbon").textContent = tk.ribbon;
      $("ticketPoster").src = thumbUrl(v);
      $("ticketDuration").textContent = fmtDuration(v.duration) || fmtBytes(v.size_bytes);
      $("ticketCollection").textContent = v.folder_code
        ? `${v.folder_code} · ${v.collection_name}`
        : v.collection_name;
      $("ticketTitle").textContent = v.title;

      const specs = [];
      if (v.placed_date) specs.push(`入库 ${v.placed_date}`);
      if (v.width && v.height) specs.push(`${v.width}×${v.height}`);
      if (v.size_bytes) specs.push(fmtBytes(v.size_bytes));
      if (v.rating > 0) specs.push("★".repeat(v.rating));
      if (v.watched_count > 0) specs.push(`已看 ${v.watched_count} 次`);
      $("ticketSpecs").textContent = specs.join(" · ");

      if (v.note && v.note.trim()) {
        $("ticketNote").textContent = `“往日手账：${v.note.trim().slice(0, 90)}”`;
        $("ticketNote").classList.remove("hidden");
      } else {
        $("ticketNote").classList.add("hidden");
      }
      $("ticketTime").textContent = tk.screened_at;

      $("reelStage").classList.add("hidden");
      $("ticketWrap").classList.remove("hidden");
    } catch (e) {
      toast(e.message);
      $("blindboxModal").classList.add("hidden");
    }
  }

  function tearTicketAndPlay() {
    if (!state.blindboxTicket) return;
    const vidId = state.blindboxTicket.video.id;
    $("cinemaTicket").classList.add("tearing");
    setTimeout(() => {
      $("blindboxModal").classList.add("hidden");
      $("cinemaTicket").classList.remove("tearing");
      openPlayer(vidId);
    }, 340);
  }

  // ------------------------------------------------------------------------
  // Screening Room Player + Personal Journal
  // ------------------------------------------------------------------------
  let noteDebounceTimer = null;

  async function openPlayer(vidId) {
    try {
      const v = await api(`/api/videos/${vidId}`);
      state.currentVideo = v;
      state.currentWatchRecorded = false;

      $("playerModal").classList.remove("hidden");
      renderPlayerInfo(v);

      const videoEl = $("mainVideo");
      videoEl.src = `/api/stream/${v.id}`;
      videoEl.playbackRate = 1;
      $("speedPills").querySelectorAll("button").forEach((b) => {
        b.classList.toggle("active", b.dataset.rate === "1");
      });
      videoEl.play().catch(() => {});
    } catch (e) {
      toast(e.message);
    }
  }

  function closePlayer() {
    const videoEl = $("mainVideo");
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
    $("playerModal").classList.add("hidden");
    state.currentVideo = null;
    loadStats();
    loadCollections();
  }

  function showVideoToast(msg) {
    const el = $("videoToast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.add("hidden"), 1800);
  }

  function renderPlayerInfo(v) {
    const colLabel = v.folder_code ? `${v.folder_code} · ${v.collection_name}` : v.collection_name;
    $("playerCollectionLink").textContent = colLabel;
    $("playerTitleBar").textContent = v.title;
    $("journalTitle").textContent = v.title;

    const metaParts = [];
    if (v.placed_at) metaParts.push(`入库 ${v.placed_at}`);
    if (v.width && v.height) metaParts.push(`${v.width}×${v.height}`);
    if (v.duration > 0) metaParts.push(fmtDuration(v.duration));
    metaParts.push(fmtBytes(v.size_bytes));
    if (v.subfolder) metaParts.push(v.subfolder);
    $("journalMeta").textContent = metaParts.join(" · ");

    if (v.watched_count > 0) {
      $("journalWatchLine").textContent = `已放映 ${v.watched_count} 场`;
      $("journalLastLine").textContent = `上次观看：${fmtRelativeDate(v.last_watched_at)}`;
    } else {
      $("journalWatchLine").textContent = "✨ 首次启封";
      $("journalLastLine").textContent = "播放满 8 秒后将自动记录本次观影";
    }

    const favBtn = $("btnPlayerFav");
    favBtn.classList.toggle("active", !!v.is_favorite);
    favBtn.textContent = v.is_favorite ? "♥" : "♡";

    renderStars(v.rating || 0);
    renderJournalTags();
    renderBookmarks(v.bookmarks || []);

    $("journalNote").value = v.note || "";
    $("noteSaveStatus").textContent = "自动保存";
  }

  function renderStars(rating) {
    const labels = ["未评分", "一般", "还不错", "值得回味", "私藏佳作", "封神必看"];
    $("starRow").querySelectorAll(".star-btn").forEach((btn) => {
      btn.classList.toggle("lit", Number(btn.dataset.star) <= rating);
    });
    $("starHint").textContent = labels[rating] || "";
  }

  function renderJournalTags() {
    const v = state.currentVideo;
    if (!v) return;
    const activeIds = new Set((v.tags || []).map((t) => t.id));
    const wrap = $("journalTags");
    wrap.innerHTML = state.tags
      .map(
        (t) => `
      <button class="tag-pill ${activeIds.has(t.id) ? "active" : ""}" data-tid="${t.id}">
        <span class="tag-dot" style="background:${escHtml(t.color)}"></span>
        <span>${escHtml(t.name)}</span>
      </button>`
      )
      .join("");

    wrap.querySelectorAll(".tag-pill").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = Number(btn.dataset.tid);
        if (activeIds.has(tid)) activeIds.delete(tid);
        else activeIds.add(tid);
        await patchCurrentVideo({ tag_ids: [...activeIds] });
        loadTags();
      });
    });
  }

  function renderBookmarks(bookmarks) {
    const wrap = $("bookmarkList");
    if (!bookmarks.length) {
      wrap.innerHTML = `<div class="mini-muted" style="padding:4px 2px">暂无高能时刻，播放时按 B 键可随手记录</div>`;
      return;
    }
    wrap.innerHTML = bookmarks
      .map(
        (bm) => `
      <div class="bm-item" data-sec="${bm.time_sec}">
        <span class="bm-item-time">${fmtDuration(bm.time_sec) || "00:00"}</span>
        <span class="bm-item-label">${escHtml(bm.label)}</span>
        <button class="bm-del" data-bm-id="${bm.id}" title="删除">×</button>
      </div>`
      )
      .join("");

    wrap.querySelectorAll(".bm-item").forEach((el) => {
      el.addEventListener("click", async (e) => {
        const del = e.target.closest(".bm-del");
        if (del) {
          e.stopPropagation();
          await api(`/api/bookmarks/${del.dataset.bmId}`, { method: "DELETE" });
          const fresh = await api(`/api/videos/${state.currentVideo.id}`);
          state.currentVideo = fresh;
          renderBookmarks(fresh.bookmarks || []);
          syncItemInGrid(fresh);
          return;
        }
        const sec = Number(el.dataset.sec || 0);
        const videoEl = $("mainVideo");
        videoEl.currentTime = sec;
        videoEl.play().catch(() => {});
        showVideoToast(`⚡ 跳转至 ${fmtDuration(sec) || "00:00"}`);
      });
    });
  }

  function syncItemInGrid(updatedVideo) {
    const idx = state.items.findIndex((x) => x.id === updatedVideo.id);
    if (idx >= 0) {
      state.items[idx] = { ...state.items[idx], ...updatedVideo };
      const card = document.querySelector(`.video-card[data-vid="${updatedVideo.id}"]`);
      if (card) {
        const favBtn = card.querySelector(".card-fav-btn");
        if (favBtn) {
          favBtn.classList.toggle("active", !!updatedVideo.is_favorite);
          favBtn.textContent = updatedVideo.is_favorite ? "♥" : "♡";
        }
        const starsEl = card.querySelector(".card-stars");
        if (starsEl) starsEl.textContent = updatedVideo.rating > 0 ? "★".repeat(updatedVideo.rating) : "";
        const img = card.querySelector(".card-thumb");
        if (img && img.src && updatedVideo.thumb_version) {
          const expected = thumbUrl(updatedVideo);
          if (!img.src.endsWith(expected)) img.src = expected;
        }
      }
    }
  }

  async function patchCurrentVideo(payload) {
    if (!state.currentVideo) return;
    const res = await api(`/api/videos/${state.currentVideo.id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    if (res.video) {
      state.currentVideo = res.video;
      renderPlayerInfo(res.video);
      syncItemInGrid(res.video);
    }
  }

  async function recordWatch(silent = false) {
    if (!state.currentVideo) return;
    const res = await api(`/api/videos/${state.currentVideo.id}/watch`, { method: "POST" });
    if (res.video) {
      state.currentVideo = res.video;
      state.currentWatchRecorded = true;
      renderPlayerInfo(res.video);
      syncItemInGrid(res.video);
      if (!silent) showVideoToast(`🎬 已记录第 ${res.video.watched_count} 次放映`);
    }
  }

  async function saveCurrentBookmark() {
    if (!state.currentVideo) return;
    const sec = $("mainVideo").currentTime || 0;
    const label = $("bmLabelInput").value.trim() || "高能时刻";
    await api(`/api/videos/${state.currentVideo.id}/bookmarks`, {
      method: "POST",
      body: JSON.stringify({ time_sec: sec, label }),
    });
    $("bmLabelInput").value = "";
    const fresh = await api(`/api/videos/${state.currentVideo.id}`);
    state.currentVideo = fresh;
    renderBookmarks(fresh.bookmarks || []);
    syncItemInGrid(fresh);
    showVideoToast(`⚡ 已标记 ${fmtDuration(sec) || "00:00"} · ${label}`);
  }

  async function updateCurrentThumb(mode) {
    if (!state.currentVideo) return;
    const sec = $("mainVideo").currentTime || 0;
    showVideoToast(mode === "random" ? "🔀 正在重新抽取封面…" : "🖼️ 正在定格当前画面为封面…");
    try {
      const res = await api(`/api/videos/${state.currentVideo.id}/thumb`, {
        method: "POST",
        body: JSON.stringify({ mode, time_sec: sec }),
      });
      if (res.video) {
        state.currentVideo = res.video;
        syncItemInGrid(res.video);
        showVideoToast("✨ 封面海报已更新");
      }
    } catch (e) {
      toast(e.message);
    }
  }

  function playAdjacent(delta) {
    if (!state.currentVideo) return;
    // Check queue first if moving forward
    if (delta > 0 && state.queue.length > 0) {
      const qIdx = state.queue.findIndex((x) => x.id === state.currentVideo.id);
      if (qIdx >= 0 && qIdx + 1 < state.queue.length) {
        openPlayer(state.queue[qIdx + 1].id);
        return;
      }
    }
    const idx = state.items.findIndex((x) => x.id === state.currentVideo.id);
    if (idx >= 0) {
      const next = state.items[idx + delta];
      if (next) {
        openPlayer(next.id);
        return;
      }
    }
    toast(delta > 0 ? "已经是本页最后一部啦" : "已经是本页第一部啦");
  }

  async function playRandomNext() {
    try {
      const payload = {
        mode: "random",
        exclude_ids: state.currentVideo ? [state.currentVideo.id] : [],
      };
      if (state.collection) payload.collection = state.collection;
      const res = await api("/api/blindbox", { method: "POST", body: JSON.stringify(payload) });
      if (res.ok && res.ticket) {
        openPlayer(res.ticket.video.id);
      }
    } catch (e) {
      toast(e.message);
    }
  }

  // ------------------------------------------------------------------------
  // Tags Creation Helper
  // ------------------------------------------------------------------------
  async function promptCreateTag() {
    const name = window.prompt("输入新的氛围/场景标签（例如：雨夜、高燃、神作）：");
    if (!name || !name.trim()) return;
    const palette = ["#d8b370", "#e06d53", "#7cb7b8", "#8ab87a", "#c98bb9", "#e29578", "#7aa2f7"];
    const color = palette[Math.floor(Math.random() * palette.length)];
    try {
      await api("/api/tags", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), color }),
      });
      await loadTags();
      toast(`已创建标签「${name.trim()}」`);
    } catch (e) {
      toast(e.message);
    }
  }

  // ------------------------------------------------------------------------
  // Settings & Prewarm Polling
  // ------------------------------------------------------------------------
  function updatePrewarmUI(pw, cached, total) {
    if (!pw) return;
    const box = $("prewarmStatusBox");
    const barWrap = $("prewarmBarWrap");
    const bar = $("prewarmBar");
    const stopBtn = $("btnPrewarmStop");

    if (pw.running) {
      const pct = pw.total ? Math.round(((pw.done + pw.failed) / pw.total) * 100) : 100;
      box.textContent = `后台预热中（${pw.collection}）：${pw.done} / ${pw.total} (${pct}%)`;
      barWrap.classList.remove("hidden");
      bar.style.width = `${pct}%`;
      stopBtn.classList.remove("hidden");
      startPrewarmPoll();
    } else {
      box.textContent = `已缓存封面：${cached || 0} / ${total || 0}`;
      barWrap.classList.add("hidden");
      stopBtn.classList.add("hidden");
      stopPrewarmPoll();
    }
  }

  function startPrewarmPoll() {
    if (state.prewarmPollTimer) return;
    state.prewarmPollTimer = setInterval(async () => {
      try {
        const s = await api("/api/stats");
        updatePrewarmUI(s.prewarm, s.cached_thumbs, s.total_videos);
      } catch {}
    }, 1500);
  }

  function stopPrewarmPoll() {
    if (state.prewarmPollTimer) {
      clearInterval(state.prewarmPollTimer);
      state.prewarmPollTimer = null;
    }
  }

  // ------------------------------------------------------------------------
  // Privacy Veil (Boss Key)
  // ------------------------------------------------------------------------
  let veilClockTimer = null;

  function togglePrivacyVeil(force) {
    const veil = $("privacyVeil");
    const show = typeof force === "boolean" ? force : veil.classList.contains("hidden");
    veil.classList.toggle("hidden", !show);
    if (show) {
      document.querySelectorAll("video").forEach((v) => {
        try { if (!v.paused) v.pause(); } catch {}
      });
      updateVeilClock();
      veilClockTimer = setInterval(updateVeilClock, 1000);
    } else if (veilClockTimer) {
      clearInterval(veilClockTimer);
      veilClockTimer = null;
    }
  }

  function updateVeilClock() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    $("veilClock").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const days = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    $("veilDate").textContent = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 · ${days[now.getDay()]}`;
  }

  // ------------------------------------------------------------------------
  // Event Wiring
  // ------------------------------------------------------------------------
  function bindEvents() {
    // Sidebar toggle & Brand Home
    $("btnToggleSidebar").addEventListener("click", () => {
      $("appLayout").classList.toggle("sidebar-collapsed");
    });

    $("btnBrandHome").addEventListener("click", () => {
      state.filter = "all";
      state.collection = "";
      state.month = "";
      state.dateRange = "";
      state.dateFrom = "";
      state.dateTo = "";
      state.tag = "";
      state.q = "";
      state.page = 1;
      $("searchInput").value = "";
      $("btnClearSearch").classList.add("hidden");
      syncDateFilterUI();
      syncShelfActive();
      renderSidebarTags();
      renderCollections();
      loadVideos(true);
    });

    // Search
    let searchTimer = null;
    $("searchInput").addEventListener("input", (e) => {
      const val = e.target.value;
      $("btnClearSearch").classList.toggle("hidden", !val);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.q = val.trim();
        state.page = 1;
        loadVideos(true);
      }, 260);
    });
    $("btnClearSearch").addEventListener("click", () => {
      $("searchInput").value = "";
      $("btnClearSearch").classList.add("hidden");
      state.q = "";
      state.page = 1;
      loadVideos(true);
    });

    // Shelf navigation
    $("shelfNav").querySelectorAll(".shelf-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.filter = btn.dataset.filter;
        state.page = 1;
        if (state.filter === "recent") {
          state.sort = "last_watched";
          $("sortSelect").value = "last_watched";
        }
        syncShelfActive();
        loadVideos(true);
      });
    });

    $("btnAddTagSidebar").addEventListener("click", promptCreateTag);
    $("btnAddTagInPlayer").addEventListener("click", promptCreateTag);

    $("collectionSort").addEventListener("change", loadCollections);
    $("collectionSearch").addEventListener("input", renderCollections);

    // Stage toolbar & Date Filter Strip
    $("btnClearFilters").addEventListener("click", () => $("btnBrandHome").click());

    $("dateRangePills").querySelectorAll(".date-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dateRange = btn.dataset.range || "";
        state.month = "";
        state.dateFrom = "";
        state.dateTo = "";
        state.page = 1;
        if (state.dateRange && state.sort === "folder") {
          state.sort = "newest_placed";
          $("sortSelect").value = "newest_placed";
        }
        syncDateFilterUI();
        loadVideos(true);
      });
    });

    $("monthSelect").addEventListener("change", (e) => {
      state.month = e.target.value;
      state.dateRange = "";
      state.dateFrom = "";
      state.dateTo = "";
      state.page = 1;
      if (state.month && state.sort === "folder") {
        state.sort = "newest_placed";
        $("sortSelect").value = "newest_placed";
      }
      syncDateFilterUI();
      loadVideos(true);
    });

    const onCustomDateChange = () => {
      state.dateFrom = $("inputDateFrom").value || "";
      state.dateTo = $("inputDateTo").value || "";
      if (state.dateFrom || state.dateTo) {
        state.dateRange = "";
        state.month = "";
        if (state.sort === "folder") {
          state.sort = "newest_placed";
          $("sortSelect").value = "newest_placed";
        }
      }
      state.page = 1;
      syncDateFilterUI();
      loadVideos(true);
    };
    $("inputDateFrom").addEventListener("change", onCustomDateChange);
    $("inputDateTo").addEventListener("change", onCustomDateChange);
    $("btnClearDateCustom").addEventListener("click", () => {
      state.dateFrom = "";
      state.dateTo = "";
      state.page = 1;
      syncDateFilterUI();
      loadVideos(true);
    });

    $("sortSelect").addEventListener("change", (e) => {
      state.sort = e.target.value;
      if (state.sort === "random") state.seed = Math.floor(Math.random() * 1000000);
      state.page = 1;
      loadVideos(true);
    });
    $("btnShuffle").addEventListener("click", () => {
      state.sort = "random";
      state.seed = Math.floor(Math.random() * 1000000);
      $("sortSelect").value = "random";
      state.page = 1;
      loadVideos(true);
      toast("🔀 已为你重新洗牌");
    });
    $("chkHoverPreview").addEventListener("change", (e) => {
      state.hoverPreview = e.target.checked;
    });
    $("btnDensity").addEventListener("click", () => {
      state.compact = !state.compact;
      $("videoGrid").classList.toggle("compact", state.compact);
      $("btnDensity").classList.toggle("active", state.compact);
    });

    // Hero rituals & Blindbox buttons
    document.querySelectorAll("[data-blindbox-mode]").forEach((btn) => {
      btn.addEventListener("click", () => openBlindbox(btn.dataset.blindboxMode, false));
    });
    $("btnOpenBlindbox").addEventListener("click", () => openBlindbox("dusty", false));
    $("btnScopedBlindbox").addEventListener("click", () => openBlindbox("dusty", true));

    // Blindbox modal
    $("btnCloseBlindbox").addEventListener("click", () => $("blindboxModal").classList.add("hidden"));
    $("blindboxModal").addEventListener("click", (e) => {
      if (e.target === $("blindboxModal")) $("blindboxModal").classList.add("hidden");
    });
    $("blindboxModes").querySelectorAll(".mode-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.blindboxMode = btn.dataset.mode;
        $("blindboxModes").querySelectorAll(".mode-pill").forEach((b) => b.classList.toggle("active", b === btn));
        drawBlindboxTicket();
      });
    });
    $("chkBlindboxScoped").addEventListener("change", drawBlindboxTicket);
    $("btnTicketRedraw").addEventListener("click", drawBlindboxTicket);
    $("btnTicketPlay").addEventListener("click", tearTicketAndPlay);
    $("btnTicketQueue").addEventListener("click", () => {
      if (state.blindboxTicket) pushToQueue(state.blindboxTicket.video);
    });
    $("btnTicketExternal").addEventListener("click", async () => {
      if (!state.blindboxTicket) return;
      const vid = state.blindboxTicket.video.id;
      await api(`/api/videos/${vid}/open-external`, { method: "POST", body: JSON.stringify({ record_watch: true }) });
      toast("🖥️ 已唤起本机播放器并记录观影");
      loadStats();
    });

    // Queue Drawer
    $("btnToggleQueue").addEventListener("click", () => $("queueDrawer").classList.toggle("open"));
    $("btnCloseQueue").addEventListener("click", () => $("queueDrawer").classList.remove("open"));
    $("btnClearQueue").addEventListener("click", () => {
      state.queue = [];
      saveQueue();
    });
    $("btnPlayQueue").addEventListener("click", () => {
      if (!state.queue.length) {
        toast("今晚片单还是空的");
        return;
      }
      $("queueDrawer").classList.remove("open");
      openPlayer(state.queue[0].id);
    });

    // Ambient Dim & Privacy Veil
    $("btnAmbientMode").addEventListener("click", () => {
      state.ambientDim = !state.ambientDim;
      document.body.classList.toggle("ambient-dim", state.ambientDim);
      $("btnAmbientMode").classList.toggle("active", state.ambientDim);
      toast(state.ambientDim ? "🕯️ 已调暗放映厅灯光" : "已恢复标准暖光");
    });
    $("btnPrivacyVeil").addEventListener("click", () => togglePrivacyVeil(true));
    $("privacyVeil").addEventListener("click", () => togglePrivacyVeil(false));

    // Screening Room Player
    $("btnClosePlayer").addEventListener("click", closePlayer);
    $("playerModal").addEventListener("click", (e) => {
      if (e.target === $("playerModal")) closePlayer();
    });
    $("playerCollectionLink").addEventListener("click", () => {
      if (!state.currentVideo) return;
      const folder = state.currentVideo.folder_raw;
      closePlayer();
      state.collection = folder;
      state.filter = "all";
      state.page = 1;
      syncShelfActive();
      renderCollections();
      loadVideos(true);
    });
    $("btnPlayerPrev").addEventListener("click", () => playAdjacent(-1));
    $("btnPlayerNext").addEventListener("click", () => playAdjacent(1));
    $("btnPlayerRandomNext").addEventListener("click", playRandomNext);

    const videoEl = $("mainVideo");
    videoEl.addEventListener("timeupdate", () => {
      const t = videoEl.currentTime || 0;
      $("bmTimePreview").textContent = fmtDuration(t) || "00:00";
      // Auto-record watch after 8s of playback (or 40% for short clips)
      if (!state.currentWatchRecorded && state.currentVideo) {
        const threshold = videoEl.duration > 0 ? Math.min(8, videoEl.duration * 0.4) : 8;
        if (t >= threshold) {
          state.currentWatchRecorded = true;
          recordWatch(true);
        }
      }
    });
    videoEl.addEventListener("ended", () => {
      if (!state.currentVideo) return;
      // Auto-advance if inside Tonight's Queue
      const qIdx = state.queue.findIndex((x) => x.id === state.currentVideo.id);
      if (qIdx >= 0 && qIdx + 1 < state.queue.length) {
        toast("🎞️ 即将衔接今晚片单下一场…");
        setTimeout(() => openPlayer(state.queue[qIdx + 1].id), 1200);
      }
    });

    $("speedPills").querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = Number(btn.dataset.rate);
        videoEl.playbackRate = r;
        $("speedPills").querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
        showVideoToast(`播放速度 ${r}x`);
      });
    });

    $("btnQuickBookmark").addEventListener("click", () => {
      $("bmLabelInput").focus();
      showVideoToast(`已锁定当前时间 ${fmtDuration(videoEl.currentTime) || "00:00"}，输入备注后回车保存`);
    });
    $("btnSaveBookmark").addEventListener("click", saveCurrentBookmark);
    $("bmLabelInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        saveCurrentBookmark();
      }
    });

    $("btnCaptureThumb").addEventListener("click", () => updateCurrentThumb("timestamp"));
    $("btnRandomThumb").addEventListener("click", () => updateCurrentThumb("random"));
    $("btnOpenExternal").addEventListener("click", async () => {
      if (!state.currentVideo) return;
      videoEl.pause();
      await api(`/api/videos/${state.currentVideo.id}/open-external`, {
        method: "POST",
        body: JSON.stringify({ record_watch: !state.currentWatchRecorded }),
      });
      state.currentWatchRecorded = true;
      showVideoToast("🖥️ 已调用本机播放器打开");
    });
    $("btnRevealFile").addEventListener("click", async () => {
      if (!state.currentVideo) return;
      if (window.VelvetRevealFile) {
        window.VelvetRevealFile(state.currentVideo.id);
      } else {
        await api(`/api/videos/${state.currentVideo.id}/reveal`, { method: "POST" });
        showVideoToast("📂 已在资源管理器中定位");
      }
    });

    $("btnDeleteVideoPlayer").addEventListener("click", () => {
      if (!state.currentVideo || !window.VelvetConfirmDelete) return;
      const vid = state.currentVideo;
      window.VelvetConfirmDelete(vid, {
        beforeDelete: () => {
          // Release browser HTTP video stream lock cleanly before Windows deletes the file
          videoEl.pause();
          videoEl.removeAttribute("src");
          videoEl.load();
        },
        afterDelete: () => {
          // Remove from queue & current page list, then advance cleanly to next video
          const qIdx = state.queue.findIndex((x) => x.id === vid.id);
          if (qIdx >= 0) {
            state.queue.splice(qIdx, 1);
            saveQueue();
          }
          const idx = state.items.findIndex((x) => x.id === vid.id);
          let nextVid = null;
          if (idx >= 0) {
            state.items.splice(idx, 1);
            nextVid = state.items[idx] || state.items[idx - 1] || null;
          }
          renderVideoGrid();
          loadStats();
          loadCollections();
          if (nextVid) {
            openPlayer(nextVid.id);
          } else {
            closePlayer();
          }
        },
      });
    });

    $("btnRecordWatch").addEventListener("click", () => recordWatch(false));
    $("btnPlayerFav").addEventListener("click", () => {
      if (!state.currentVideo) return;
      patchCurrentVideo({ is_favorite: !state.currentVideo.is_favorite });
    });

    $("starRow").querySelectorAll(".star-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!state.currentVideo) return;
        const val = Number(btn.dataset.star);
        const next = state.currentVideo.rating === val ? 0 : val;
        patchCurrentVideo({ rating: next });
      });
    });

    $("journalNote").addEventListener("input", (e) => {
      $("noteSaveStatus").textContent = "保存中…";
      clearTimeout(noteDebounceTimer);
      noteDebounceTimer = setTimeout(async () => {
        if (!state.currentVideo) return;
        await api(`/api/videos/${state.currentVideo.id}`, {
          method: "PATCH",
          body: JSON.stringify({ note: e.target.value }),
        });
        state.currentVideo.note = e.target.value;
        syncItemInGrid(state.currentVideo);
        $("noteSaveStatus").textContent = "已自动保存 ✓";
      }, 500);
    });

    // Settings Modal
    $("btnOpenSettings").addEventListener("click", () => {
      $("settingsModal").classList.remove("hidden");
      loadStats();
    });
    $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
    $("settingsModal").addEventListener("click", (e) => {
      if (e.target === $("settingsModal")) $("settingsModal").classList.add("hidden");
    });

    $("btnSaveRootAndScan").addEventListener("click", async () => {
      const root = $("inputMediaRoot").value.trim();
      if (!root) return;
      toast("正在扫描片库，请稍候…");
      try {
        await api("/api/config", { method: "POST", body: JSON.stringify({ media_root: root }) });
        const res = await api("/api/scan", { method: "POST", body: JSON.stringify({ media_root: root }) });
        if (!res.ok) throw new Error(res.error);
        toast(`扫描完成：共 ${res.total} 部影片（新增 ${res.added}）`);
        await refreshAll();
      } catch (e) {
        toast(e.message);
      }
    });

    $("btnRescanNow").addEventListener("click", async () => {
      toast("正在增量扫描新影片…");
      try {
        const res = await api("/api/scan", { method: "POST" });
        if (!res.ok) throw new Error(res.error);
        toast(`同步完成：共 ${res.total} 部（新增 ${res.added}，耗时 ${res.elapsed_ms}ms）`);
        await refreshAll();
      } catch (e) {
        toast(e.message);
      }
    });

    $("btnPrewarmCurrent").addEventListener("click", async () => {
      const res = await api("/api/prewarm/start", {
        method: "POST",
        body: JSON.stringify({ collection: state.collection || "" }),
      });
      toast("已开启后台封面预热");
      updatePrewarmUI(res.state, state.stats?.cached_thumbs, state.stats?.total_videos);
    });
    $("btnPrewarmAll").addEventListener("click", async () => {
      const res = await api("/api/prewarm/start", {
        method: "POST",
        body: JSON.stringify({ collection: "" }),
      });
      toast("已开启全片库后台封面预热");
      updatePrewarmUI(res.state, state.stats?.cached_thumbs, state.stats?.total_videos);
    });
    $("btnPrewarmStop").addEventListener("click", async () => {
      await api("/api/prewarm/stop", { method: "POST" });
      toast("已暂停后台预热");
      setTimeout(loadStats, 500);
    });

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";

      // Privacy Veil shortcut H works anytime when not typing
      if (!typing && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        togglePrivacyVeil();
        return;
      }

      if (!$("privacyVeil").classList.contains("hidden")) {
        if (e.key === "Escape") togglePrivacyVeil(false);
        return;
      }

      const playerOpen = !$("playerModal").classList.contains("hidden");
      if (playerOpen) {
        if (e.key === "Escape") {
          closePlayer();
          return;
        }
        if (typing) return;

        if (e.key === " ") {
          e.preventDefault();
          videoEl.paused ? videoEl.play() : videoEl.pause();
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          videoEl.currentTime = Math.min(videoEl.duration || 0, videoEl.currentTime + 5);
          showVideoToast("⏩ +5 秒");
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          videoEl.currentTime = Math.max(0, videoEl.currentTime - 5);
          showVideoToast("⏪ -5 秒");
        } else if (e.key === "b" || e.key === "B") {
          e.preventDefault();
          $("bmLabelInput").focus();
          showVideoToast(`⚡ 锁定 ${fmtDuration(videoEl.currentTime) || "00:00"}`);
        } else if (e.key === "f" || e.key === "F") {
          e.preventDefault();
          if (document.fullscreenElement) document.exitFullscreen();
          else videoEl.requestFullscreen?.();
        }
        return;
      }

      if (typing) return;

      const v2Open =
        ($("reelsOverlay") && !$("reelsOverlay").classList.contains("hidden")) ||
        ($("wallModal") && !$("wallModal").classList.contains("hidden")) ||
        ($("tournamentModal") && !$("tournamentModal").classList.contains("hidden"));
      if (v2Open) return;

      if (e.key === "/") {
        e.preventDefault();
        $("searchInput").focus();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        openBlindbox("dusty", false);
      } else if (e.key === "Escape") {
        $("blindboxModal").classList.add("hidden");
        $("settingsModal").classList.add("hidden");
        $("queueDrawer").classList.remove("open");
      }
    });
  }

  function syncShelfActive() {
    $("shelfNav").querySelectorAll(".shelf-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.filter === state.filter);
    });
  }

  function selectCollection(folderRaw) {
    state.collection = folderRaw || "";
    state.filter = "all";
    state.page = 1;
    syncShelfActive();
    renderCollections();
    loadVideos(true);
  }

  // Expose clean bridge for V2 feature modules (features.js)
  window.VelvetApp = {
    state,
    api,
    toast,
    thumbUrl,
    fmtDuration,
    fmtBytes,
    escHtml,
    openPlayer,
    closePlayer,
    openBlindbox,
    togglePrivacyVeil,
    syncShelfActive,
    renderQueue,
    pushToQueue,
    loadStats,
    loadTags,
    loadCollections,
    loadVideos,
    refreshAll,
    selectCollection,
    syncItemInGrid,
    showVideoToast,
    getActiveScopeInfo,
  };

  async function refreshAll() {
    await Promise.all([loadStats(), loadTags(), loadCollections(), loadVideos(false)]);
  }

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------
  async function init() {
    bindEvents();
    renderQueue();
    try {
      await refreshAll();
    } catch (e) {
      toast(`初始化失败：${e.message}`, 5000);
    }
  }

  init();
})();
