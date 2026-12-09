(function () {
  "use strict";

  const POLL_MS = 2000;
  const TICK_MS = 1000;
  const isFilePage = window.location.protocol === "file:";

  const state = {
    online: false,
    started: false,
    polling: false,
    fetchedAt: 0,
    failures: 0,
    inFlight: false,
    refreshing: false,
    license: null,
    licenseExpiresAt: 0,
    licenseTotal: 0,
    events: [],
    eventSignature: "",
    renderedSignature: "",
    renderedFilter: "",
    filter: "all"
  };

  const ICONS = {
    injection: "#i-bolt",
    license: "#i-key",
    network: "#i-wifi",
    security: "#i-shield",
    build: "#i-cpu",
    discord: "#i-discord",
    default: "#i-activity"
  };

  const CATEGORY_LABEL = {
    injection: "Injeção",
    license: "Licença",
    network: "Rede",
    security: "Segurança",
    build: "Build",
    discord: "Discord"
  };

  const SOURCE_LABEL = {
    ipc: "Discord ao vivo",
    "owner-config": "Perfil salvo",
    keyauth: "Licença KeyAuth",
    local: "Local",
    bridge: "Bridge local",
    security: "Segurança",
    loader: "Loader",
    "loader-cs2": "Loader CS2"
  };

  const dateTimeFmt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });

  const timeFmt = new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });

  const dateFmt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });

  const dayFmt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "long",
    year: "numeric"
  });

  const $ = (id) => document.getElementById(id);

  function setText(id, value, fallback) {
    const el = $(id);
    if (!el) return;
    const text = value === null || value === undefined || value === "" ? (fallback === undefined ? "—" : fallback) : String(value);
    el.textContent = text;
    if (text === "—") el.removeAttribute("title");
  }

  function setTitle(id, value) {
    const el = $(id);
    if (!el) return;
    if (value) el.setAttribute("title", String(value));
    else el.removeAttribute("title");
  }

  function setBadge(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.className = "badge-state " + (tone || "idle");
    el.textContent = text || "—";
  }

  function parseTime(value) {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number") {
      return new Date(value < 1e12 ? value * 1000 : value);
    }
    const text = String(value);
    if (/^\d+$/.test(text)) {
      const numeric = Number(text);
      return new Date(numeric < 1e12 ? numeric * 1000 : numeric);
    }
    const parsed = new Date(text);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  function formatDateTime(value) {
    const date = parseTime(value);
    return date ? dateTimeFmt.format(date) : "—";
  }

  function formatTime(value) {
    const date = parseTime(value);
    return date ? timeFmt.format(date) : "—";
  }

  function formatDate(value) {
    const date = parseTime(value);
    return date ? dateFmt.format(date) : "—";
  }

  function formatRelative(value) {
    const date = parseTime(value);
    if (!date) return "—";
    const delta = Date.now() - date.getTime();
    if (delta < 0) return "agora";
    const seconds = Math.round(delta / 1000);
    if (seconds < 45) return "agora";
    if (seconds < 90) return "há 1 min";
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return "há " + minutes + " min";
    const hours = Math.round(minutes / 60);
    if (hours < 24) return "há " + hours + " h";
    const days = Math.round(hours / 24);
    if (days < 7) return "há " + days + " d";
    return formatDate(date);
  }

  function formatEventTime(value) {
    const date = parseTime(value);
    if (!date) return "—";
    if (date.toDateString() === new Date().toDateString()) {
      return formatRelative(value);
    }
    return formatTime(value).slice(0, 5);
  }

  function formatCountdown(totalSeconds) {    const total = Math.max(0, Math.floor(totalSeconds));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = (value) => String(value).padStart(2, "0");
    if (days > 0) return days + "d " + pad(hours) + "h " + pad(minutes) + "m " + pad(seconds) + "s";
    if (hours > 0) return pad(hours) + "h " + pad(minutes) + "m " + pad(seconds) + "s";
    return pad(minutes) + "m " + pad(seconds) + "s";
  }

  function formatOnline(totalSeconds) {
    const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    if (total < 60) return total + "s";
    if (total < 3600) return Math.floor(total / 60) + " min";
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (hours < 24) return hours + "h " + String(minutes).padStart(2, "0") + "m";
    const days = Math.floor(hours / 24);
    return days + "d " + (hours % 24) + "h";
  }

  function formatUptime(totalSeconds) {
    const total = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    if (total < 60) return total + "s";
    if (total < 3600) return Math.floor(total / 60) + "m " + String(total % 60).padStart(2, "0") + "s";
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (hours < 24) return hours + "h " + String(minutes).padStart(2, "0") + "m";
    return Math.floor(hours / 24) + "d " + (hours % 24) + "h";
  }

  function initialsOf(name, fallback) {
    const clean = String(name || "").trim();
    if (!clean) return fallback || "VX";
    const parts = clean.split(/\s+/).filter((part) => /[A-Za-z0-9\u00c0-\u024f]/.test(part));
    if (parts.length === 0) return fallback || "VX";
    return parts.slice(0, 2).map((part) => part.charAt(0)).join("").toUpperCase().slice(0, 2);
  }

  function proxiedAvatarUrl(url) {
    if (!url) return "";
    const text = String(url);
    if (/^https:\/\/cdn\.discordapp\.com\//i.test(text)) {
      return "/api/avatar?u=" + encodeURIComponent(text);
    }
    return text;
  }

  function safeAvatarUrl(url) {
    const text = proxiedAvatarUrl(url);
    if (!text) return "";
    if (/^https:\/\//i.test(text)) return text;
    if (/^\/api\/avatar\?u=/i.test(text)) return text;
    return "";
  }

  function sourceLabel(profile) {
    if (!profile) return "—";
    if (profile.source === "token") return "Sessão local";
    if (profile.live) return "Discord ao vivo";
    return SOURCE_LABEL[profile.source] || "Local";
  }

  function setLiveState(mode) {
    const pill = $("hist-live");
    const label = $("hist-live-label");
    if (!pill || !label) return;
    pill.dataset.state = mode;
    label.textContent = mode === "online" ? "Ao vivo" : mode === "offline" ? "Offline" : "Conectando";
  }

  function showBanner(text, showLink) {
    const banner = $("hist-banner");
    if (!banner) return;
    banner.hidden = false;
    setText("hist-banner-text", text, "Bridge local indisponível.");
    const link = $("hist-banner-link");
    if (link) link.hidden = !showLink;
  }

  function hideBanner() {
    const banner = $("hist-banner");
    if (banner) banner.hidden = true;
  }

  function setServiceState(id, text, tone) {
    const el = $(id);
    if (!el) return;
    el.classList.toggle("offline", tone === "offline");
    el.classList.toggle("pending", tone === "pending");
    const label = el.querySelector("span");
    if (label) label.textContent = text;
  }

  function applyAvatar(prefix, profile, fallbackInitials) {
    const box = $(prefix + "-avatar");
    const img = $(prefix + "-img");
    const initials = $(prefix + "-initials");
    if (!box || !img || !initials) return;

    initials.textContent = initialsOf(profile && profile.name, fallbackInitials);
    const url = safeAvatarUrl(profile && profile.avatarUrl);
    if (url) {
      if (img.getAttribute("src") !== url) img.src = url;
      img.hidden = false;
      initials.hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute("src");
      initials.hidden = false;
    }
    box.classList.toggle("offline", !(profile && profile.live));
  }

  function applyTopAvatar(id, profile, fallbackInitials) {
    const box = $(id);
    if (!box) return;
    const img = box.querySelector("img");
    const fallback = box.querySelector(".avatar-fallback");
    if (!img || !fallback) return;

    fallback.textContent = initialsOf(profile && profile.name, fallbackInitials);
    const url = safeAvatarUrl(profile && profile.avatarUrl);
    if (url) {
      if (img.getAttribute("src") !== url) img.src = url;
      img.hidden = false;
      fallback.hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute("src");
      fallback.hidden = false;
    }

    let dot = box.querySelector(".online");
    if (!dot) {
      dot = document.createElement("span");
      dot.className = "online";
      box.appendChild(dot);
    }
    dot.hidden = !(profile && profile.live);
    box.classList.toggle("offline", !(profile && profile.live));
    if (profile) {
      const role = id === "top-owner" ? "Dono" : "Cliente";
      const mode = profile.source === "token" ? "sessão local" : profile.live ? "Discord ao vivo" : "offline";
      box.title = profile.name + " · " + role + " · " + mode;
    }
  }

  function applyTarget(target) {
    if (!target) return;
    const running = target.running === true;
    const injected = target.injected === true;

    if (injected) setBadge("inject-badge", "Injetado", "ok");
    else if (running) setBadge("inject-badge", "Aguardando", "warn");
    else setBadge("inject-badge", "Fechado", "idle");

    setText("inject-value", injected ? "Menu injetado" : running ? "Jogo aberto" : "Jogo fechado");

    let injectNote = "O jogo não está aberto nesta máquina.";
    if (injected) {
      if (target.detection === "module") injectNote = "Módulo do Vexor carregado no processo do jogo.";
      else if (target.detection === "log") injectNote = "Injeção confirmada pelo log do loader.";
      else if (target.detection === "file-lock") injectNote = "DLL em uso: injeção provável, módulo não exposto.";
      else injectNote = "Injeção detectada nesta máquina.";
    } else if (running) {
      injectNote = "O jogo está aberto, mas o menu não foi detectado.";
    }
    setText("inject-note", injectNote);

    setText("inject-process", target.displayName ? target.displayName + " · " + target.process : target.process);
    setTitle("inject-process", target.process);
    setText("inject-pid", target.pid || "—");
    setText("inject-started", target.startedAtIso ? formatTime(target.startedAtIso) : "—");
    setTitle("inject-started", target.startedAtIso ? formatDateTime(target.startedAtIso) : "");

    let menuBadge = "Não detectado";
    let menuTone = "idle";
    let menuValue = "Não detectado";
    let menuNote = running ? "Nenhum módulo do Vexor carregado no jogo." : "Abra o jogo para verificar o menu.";

    if (target.moduleLoaded === true) {
      menuBadge = "Detectado";
      menuTone = "ok";
      menuValue = "Menu detectado";
      menuNote = (target.moduleName || target.module) + " carregada no processo.";
    } else if (target.detection === "file-lock") {
      menuBadge = "Suspeita";
      menuTone = "warn";
      menuValue = "DLL em uso";
      menuNote = "A DLL está bloqueada, mas o módulo não pôde ser lido.";
    } else if (target.moduleLoaded === null || target.moduleLoaded === undefined) {
      menuBadge = "Indefinido";
      menuTone = "idle";
      menuValue = "Não verificável";
      menuNote = target.moduleAccess === "denied"
        ? "Sem permissão para ler os módulos do processo."
        : "O estado do módulo não pôde ser lido.";
    }

    setBadge("menu-badge", menuBadge, menuTone);
    setText("menu-value", menuValue);
    setText("menu-note", menuNote);
    setText("menu-module", target.moduleName || target.module || "—");
    setTitle("menu-module", target.moduleName || target.module || "");

    const detectionLabels = {
      module: "Módulo no processo",
      log: "Log do loader",
      "file-lock": "DLL em uso",
      none: "Nenhuma"
    };
    setText("menu-detection", detectionLabels[target.detection] || "—");
    setText("menu-dll", target.dllLocked ? "Em uso" : "Livre");
  }

  function updateLicenseCountdown() {
    const license = state.license;
    if (!license) return;

    const nowSeconds = Date.now() / 1000;
    const remaining = state.licenseExpiresAt > 0
      ? Math.max(0, state.licenseExpiresAt - nowSeconds)
      : Math.max(0, Number(license.secondsLeft) || 0);
    const ratio = state.licenseTotal > 0
      ? Math.max(0, Math.min(1, remaining / state.licenseTotal))
      : 0;
    const expired = state.licenseExpiresAt > 0
      ? remaining <= 0
      : license.status === "expired";

    const value = $("license-countdown");
    if (value) {
      value.textContent = expired ? "Expirada" : remaining > 0 ? formatCountdown(remaining) : "—";
      value.classList.toggle("warn", !expired && remaining > 0 && remaining < 3 * 86400);
      value.classList.toggle("err", expired);
    }

    const bar = $("license-bar");
    const fill = $("license-fill");
    if (bar) {
      bar.classList.toggle("warn", !expired && remaining > 0 && remaining < 3 * 86400);
      bar.classList.toggle("err", expired);
    }
    if (fill) fill.style.width = (ratio * 100).toFixed(2) + "%";

    setText("license-ratio", state.licenseTotal > 0 ? Math.round(ratio * 100) + "% restante" : "—");
    setText("license-expires", state.licenseExpiresAt > 0 ? "expira " + formatDate(state.licenseExpiresAt * 1000) : "—");
    setTitle("license-expires", license.expiresAtIso ? formatDateTime(license.expiresAtIso) : "");

    let tone = "idle";
    let label = "Indefinida";
    if (license.ok) {
      if (expired) {
        tone = "err";
        label = "Expirada";
      } else if (remaining < 3 * 86400) {
        tone = "warn";
        label = "Expirando";
      } else {
        tone = "ok";
        label = "Ativa";
      }
    }
    setBadge("license-badge", label, tone);
  }

  function applyLicense(license) {
    if (!license) return;
    state.license = license;
    state.licenseExpiresAt = Number(license.expiresAt) || 0;
    state.licenseTotal = Number(license.totalSeconds) || 0;

    updateLicenseCountdown();

    let note;
    if (!license.ok) {
      note = license.error || "Licença indisponível no momento.";
    } else if (license.status === "expired") {
      note = "A licença expirou. Gere uma nova key para continuar.";
    } else if (license.error) {
      note = "Última leitura falhou: " + license.error;
    } else {
      note = "Plano " + (license.plan || "default") + " · sincronizada " + formatRelative(license.updatedAtIso);
    }
    setText("license-note", note);
    setTitle("license-note", note);

    setText("license-account", license.account);
    setText("license-plan", license.plan);
    setText("license-key", license.keyMasked);
    setTitle("license-key", license.keyMasked || "");
  }

  function applyNetwork(network) {
    if (!network) return;
    const ok = network.ok === true && !!network.ip;

    setBadge("ip-badge", ok ? "Online" : "Offline", ok ? "ok" : "err");
    setText("ip-value", network.ip);
    setTitle("ip-value", network.ip || "");

    if (ok) {
      const place = [network.city, network.region, network.country].filter(Boolean).join(" · ");
      setText("ip-location", place || "Localização indisponível.");
      setText("ip-isp", network.isp);
      setText("ip-timezone", network.timezone);
      setText("ip-updated", formatRelative(network.updatedAtIso));
      setTitle("ip-updated", network.updatedAtIso ? formatDateTime(network.updatedAtIso) : "");
    } else {
      setText("ip-location", network.error || "IP público indisponível.");
      setText("ip-isp", "—");
      setText("ip-timezone", "—");
      setText("ip-updated", "—");
    }
  }

  function applyProfileCard(prefix, profile, data) {
    const name = profile && profile.name ? profile.name : prefix === "owner" ? "Dono" : "Cliente Vexor";
    setText(prefix + "-name", name);
    setText(prefix + "-handle", profile && profile.handle ? profile.handle : profile && profile.username ? "@" + profile.username : "—");

    applyAvatar(prefix, profile, prefix === "owner" ? "DN" : "CL");

    const src = $(prefix + "-src");
    if (src) {
      src.textContent = sourceLabel(profile);
      src.classList.toggle("is-live", !!(profile && profile.live));
    }

    if (prefix === "client") {
      const account = data && data.local && data.local.account ? data.local.account.username : profile && profile.username;
      setText("client-account", account);
      setText("client-license", data && data.license ? data.license.keyMasked : "—");
      setTitle("client-license", data && data.license ? "Plano " + (data.license.plan || "default") : "");
    } else {
      setText("owner-source", sourceLabel(profile));
      setText("owner-discord", profile && profile.id ? "vinculado" : "não vinculado");
      setTitle("owner-discord", profile && profile.id ? "ID " + profile.id : "");
    }
  }

  function applyProfiles(data) {
    const profiles = data.profiles || {};
    applyProfileCard("client", profiles.client, data);
    applyProfileCard("owner", profiles.owner, data);
    applyTopAvatar("top-client", profiles.client, "CL");
    applyTopAvatar("top-owner", profiles.owner, "DN");
  }

  function applyBuild(build) {
    if (!build || !build.exists) {
      setBadge("build-badge", "Ausente", "err");
      setText("build-name", build && build.name ? build.name : "0xVoid Internal.dll");
      setText("build-size", "—");
      setText("build-modified", "—");
      setText("build-hash", "—");
      setText("build-protection", "DLL não encontrada");
      return;
    }

    setText("build-name", build.name);
    setTitle("build-name", build.path || "");
    setText("build-size", Number(build.sizeMb || 0).toFixed(2) + " MB");
    setText("build-modified", formatDateTime(build.modifiedAtIso));
    setText("build-hash", build.sha256Short);
    setTitle("build-hash", build.sha256 || "");

    const protection = build.protection || {};
    if (protection.present && protection.matches) {
      setBadge("build-badge", "Verificado", "ok");
      setText("build-protection", "OK · v" + (protection.version || "?"));
    } else if (protection.present) {
      setBadge("build-badge", "Divergente", "err");
      setText("build-protection", "hash divergente");
    } else {
      setBadge("build-badge", "Sem manifesto", "warn");
      setText("build-protection", "manifesto ausente");
    }
  }

  function applyUsage(data) {
    const stats = data.local && data.local.stats ? data.local.stats : null;
    if (!stats || !stats.present) {
      setBadge("usage-badge", "Sem dados", "idle");
      setText("usage-launches", "0");
      setText("usage-online", "0s");
      return;
    }
    setBadge("usage-badge", "Local", "ok");
    setText("usage-launches", stats.launches || 0);
    setText("usage-online", formatOnline(stats.onlineSeconds));
    setTitle("usage-online", stats.updatedAtIso ? "Atualizado " + formatDateTime(stats.updatedAtIso) : "");
  }

  function applyBridge(bridge, license, generatedAtIso) {
    if (!bridge) return;
    setBadge("bridge-badge", "Online", "ok");
    setText("bridge-address", (bridge.host || "127.0.0.1") + ":" + (bridge.port || "—"));
    setText("bridge-uptime", formatUptime(bridge.uptimeSec));
    setText("bridge-mode", bridge.readOnly ? "somente leitura" : "—");
    setText("bridge-last", formatTime(generatedAtIso));
    setTitle("bridge-last", generatedAtIso ? formatDateTime(generatedAtIso) : "");

    setServiceState("svc-bridge", "Online", "online");
    if (license) {
      if (!license.ok) setServiceState("svc-keyauth", "Offline", "offline");
      else if (license.error) setServiceState("svc-keyauth", "Cache", "pending");
      else setServiceState("svc-keyauth", "Online", "online");
    }
  }

  function renderTimeline() {
    const container = $("hist-events");
    if (!container) return;

    const filter = state.filter;
    const events = state.events.filter((event) => filter === "all" || event.category === filter);

    container.textContent = "";

    if (events.length === 0) {
      const empty = document.createElement("div");
      empty.className = "timeline-empty";
      empty.textContent = state.online
        ? "Nenhum evento para este filtro."
        : "Sem conexão com o bridge local.";
      container.appendChild(empty);
      state.renderedSignature = state.eventSignature;
      state.renderedFilter = filter;
      return;
    }

    const grouped = [];
    const seen = new Map();
    events.forEach((event) => {
      const date = parseTime(event.timeIso) || parseTime(event.time);
      const dayKey = date ? date.toDateString() : "";
      const key = [event.source, event.category, event.title, event.detail, dayKey].join("|");
      const existing = seen.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        const copy = Object.assign({}, event, { count: 1 });
        seen.set(key, copy);
        grouped.push(copy);
      }
    });

    let currentDay = "";
    grouped.forEach((event) => {
      const date = parseTime(event.timeIso) || parseTime(event.time);
      const dayKey = date ? date.toDateString() : "";
      if (dayKey && dayKey !== currentDay) {
        currentDay = dayKey;
        const day = document.createElement("div");
        day.className = "tl-day";
        const today = new Date().toDateString();
        const yesterday = new Date(Date.now() - 86400000).toDateString();
        day.textContent = dayKey === today ? "Hoje" : dayKey === yesterday ? "Ontem" : dayFmt.format(date);
        container.appendChild(day);
      }

      const severity = ["info", "success", "warning", "error"].indexOf(event.severity) >= 0 ? event.severity : "info";
      const category = ICONS[event.category] ? event.category : "default";

      const item = document.createElement("div");
      item.className = "tl-item sev-" + severity;

      const dot = document.createElement("span");
      dot.className = "tl-dot cat-" + category;
      dot.innerHTML = '<svg class="ic"><use href="' + ICONS[category] + '"/></svg>';

      const body = document.createElement("div");
      body.className = "tl-body";

      const top = document.createElement("div");
      top.className = "tl-top";

      const sev = document.createElement("span");
      sev.className = "tl-sev sev-" + severity;

      const title = document.createElement("b");
      title.textContent = event.title || "Evento";

      const time = document.createElement("span");
      time.className = "tl-time";
      time.textContent = formatEventTime(event.timeIso || event.time);
      if (event.timeIso) {
        time.dataset.time = event.timeIso;
        time.title = formatDateTime(event.timeIso);
      }

      top.appendChild(sev);
      top.appendChild(title);
      top.appendChild(time);

      const detail = document.createElement("p");
      detail.textContent = event.detail || "—";

      const tags = document.createElement("div");
      tags.className = "tl-tags";
      const sourceText = event.sourceLabel || SOURCE_LABEL[event.source] || event.source || "Evento";
      const source = document.createElement("span");
      source.textContent = sourceText;
      tags.appendChild(source);
      const categoryText = CATEGORY_LABEL[event.category];
      if (categoryText && categoryText !== sourceText) {
        const categoryTag = document.createElement("span");
        categoryTag.textContent = categoryText;
        tags.appendChild(categoryTag);
      }
      if (event.code !== null && event.code !== undefined && event.code !== "") {
        const codeTag = document.createElement("span");
        codeTag.textContent = "código " + event.code;
        tags.appendChild(codeTag);
      }
      if (event.count > 1) {
        const countTag = document.createElement("span");
        countTag.className = "tl-count";
        countTag.textContent = "×" + event.count;
        countTag.title = event.count + " ocorrências agrupadas";
        tags.appendChild(countTag);
      }

      body.appendChild(top);
      body.appendChild(detail);
      body.appendChild(tags);
      item.appendChild(dot);
      item.appendChild(body);
      container.appendChild(item);
    });

    state.renderedSignature = state.eventSignature;
    state.renderedFilter = filter;
  }

  function applyEvents(rawEvents) {
    const list = Array.isArray(rawEvents) ? rawEvents : rawEvents ? [rawEvents] : [];
    state.events = list;
    state.eventSignature = list.map((event) => event.id).join("|");
    if (state.eventSignature !== state.renderedSignature || state.filter !== state.renderedFilter) {
      renderTimeline();
    }
  }

  function refreshRelativeTimes() {
    document.querySelectorAll(".tl-time[data-time]").forEach((element) => {
      element.textContent = formatEventTime(element.dataset.time);
    });
  }

  function applySnapshot(data) {
    state.fetchedAt = Date.now();
    state.failures = 0;
    state.online = true;
    setLiveState("online");
    hideBanner();

    applyTarget(data.target || {});
    applyLicense(data.license || null);
    applyNetwork(data.network || null);
    applyProfiles(data);
    applyBuild(data.build || null);
    applyUsage(data);
    applyBridge(data.bridge || null, data.license || null, data.generatedAtIso);
    applyEvents(data.events);
  }

  function updateSyncText() {
    const sync = $("hist-sync");
    if (!sync) return;
    if (!state.online) {
      sync.textContent = state.started ? "sem resposta do bridge" : "aguardando bridge";
      return;
    }
    const age = Math.max(0, Math.round((Date.now() - state.fetchedAt) / 1000));
    sync.textContent = age < 3 ? "atualizado agora" : "atualizado há " + age + "s";
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const config = Object.assign({ cache: "no-store", signal: controller.signal }, options || {});
    return fetch(url, config).finally(() => clearTimeout(timer));
  }

  async function fetchSnapshot() {
    if (isFilePage || state.inFlight) return;
    if (!window.VexorAuth || !window.VexorAuth.isOwner()) return;
    state.inFlight = true;
    try {
      const response = await fetchWithTimeout("/api/snapshot", {
        headers: { Accept: "application/json" }
      }, 9000);
      if (response.status === 401) {
        state.inFlight = false;
        if (window.VexorAuth) window.VexorAuth.refresh();
        return;
      }
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (!data || data.ok !== true) throw new Error((data && data.error) || "snapshot inválido");
      applySnapshot(data);
    } catch (error) {
      state.failures += 1;
      if (state.failures >= 2 || !state.started) {
        state.online = false;
        setLiveState("offline");
        showBanner("O bridge local não respondeu em 127.0.0.1:8787. Abra o painel pelo atalho Abrir painel Vexor.cmd para carregar os dados desta máquina.", false);
      }
    } finally {
      state.started = true;
      state.inFlight = false;
    }
  }

  async function manualRefresh() {
    if (isFilePage || state.refreshing) return;
    if (!window.VexorAuth || !window.VexorAuth.isOwner()) return;
    const button = $("hist-refresh");
    const original = button ? button.innerHTML : "";
    state.refreshing = true;
    if (button) {
      button.disabled = true;
      button.innerHTML = '<svg class="ic"><use href="#i-refresh"/></svg>Atualizando…';
    }

    try {
      const response = await fetchWithTimeout("/api/refresh?what=all", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: "{}"
      }, 35000);
      if (!response.ok) throw new Error("HTTP " + response.status);
      const data = await response.json();
      if (!data || data.ok !== true) throw new Error((data && data.error) || "resposta inválida");
      applySnapshot(data);
    } catch (error) {
      state.failures += 1;
      state.online = false;
      setLiveState("offline");
      showBanner("Não foi possível atualizar pelo bridge local. Verifique se o atalho Abrir painel Vexor.cmd ainda está aberto.", false);
    } finally {
      state.refreshing = false;
      state.started = true;
      if (button) {
        button.disabled = false;
        button.innerHTML = original;
      }
    }
  }

  function bindFilters() {
    const filters = $("hist-filters");
    if (!filters) return;
    filters.addEventListener("click", (event) => {
      const button = event.target.closest("[data-filter]");
      if (!button) return;
      state.filter = button.dataset.filter || "all";
      filters.querySelectorAll("[data-filter]").forEach((item) => {
        item.classList.toggle("on", item === button);
      });
      renderTimeline();
    });
  }

  function bindImageFallbacks() {
    document.querySelectorAll(".avatar img, .profile-avatar img").forEach((img) => {
      img.addEventListener("error", () => {
        img.hidden = true;
        const parent = img.parentElement;
        if (!parent) return;
        const fallback = parent.querySelector(".avatar-fallback, span:not(.online)");
        if (fallback) fallback.hidden = false;
      });
    });
  }

  function startPolling() {
    if (state.polling) return;
    state.polling = true;
    state.failures = 0;
    state.started = false;
    setLiveState("pending");
    updateSyncText();

    let relativeTick = 0;
    setInterval(() => {
      updateLicenseCountdown();
      updateSyncText();
      relativeTick += 1;
      if (relativeTick >= 15) {
        relativeTick = 0;
        refreshRelativeTimes();
      }
    }, TICK_MS);

    setInterval(() => {
      if (!document.hidden) fetchSnapshot();
    }, POLL_MS);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) fetchSnapshot();
    });

    window.addEventListener("vexor:navigate", (event) => {
      if (event.detail && event.detail.page === "history") fetchSnapshot();
    });

    fetchSnapshot();
  }

  function start() {
    bindFilters();
    bindImageFallbacks();

    const refresh = $("hist-refresh");
    if (refresh) refresh.addEventListener("click", manualRefresh);

    if (isFilePage) {
      state.online = false;
      showBanner("Este arquivo foi aberto direto no navegador. Use o atalho Abrir painel Vexor.cmd e acesse 127.0.0.1:8787 para carregar os dados reais.", true);
      updateSyncText();
      setInterval(() => {
        updateLicenseCountdown();
        updateSyncText();
      }, TICK_MS);
      return;
    }

    const sync = () => {
      if (window.VexorAuth && window.VexorAuth.isOwner()) startPolling();
    };

    window.addEventListener("vexor:auth", sync);
    sync();
  }

  start();
})();
