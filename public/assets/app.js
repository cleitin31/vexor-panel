(function () {
  const viewsByPage = {
    dashboard: "dashboard",
    downloads: "downloads",
    redeem: "redeem",
    customize: "customize",
    keys: "keys",
    config: "empty",
    history: "history",
    help: "empty"
  };

  const emptyCopy = {
    config: ["Minhas configurações", "Seus temas e preferências ficarão aqui.", "#i-settings"],
    help: ["Central de ajuda", "As guias de ajuda estarão disponíveis aqui.", "#i-help"]
  };

  const emptyTitle = document.getElementById("empty-title");
  const emptySub = document.getElementById("empty-sub");
  const emptyIcon = document.getElementById("empty-icon-use");

  function allowed(page) {
    if (!window.VexorAuth) return page === "dashboard";
    return window.VexorAuth.canAccess(page);
  }

  function go(page) {
    const auth = window.VexorAuth;
    if (auth && auth.ready && !allowed(page)) {
      page = "dashboard";
    }
    const view = viewsByPage[page] || "dashboard";
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === "view-" + view);
    });
    document.querySelectorAll(".side-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.page === page);
    });
    if (emptyCopy[page] && emptyTitle && emptySub && emptyIcon) {
      emptyTitle.textContent = emptyCopy[page][0];
      emptySub.textContent = emptyCopy[page][1];
      emptyIcon.setAttribute("href", emptyCopy[page][2]);
    }
    const downloadsLocked = page === "downloads" && auth && auth.ready && !auth.downloadsUnlocked();
    const locked = document.getElementById("downloads-locked");
    const cards = document.querySelectorAll("[data-download-card]");
    if (locked) locked.hidden = !downloadsLocked;
    cards.forEach((card) => { card.hidden = !!downloadsLocked; });
    window.scrollTo(0, 0);
    window.dispatchEvent(new CustomEvent("vexor:navigate", { detail: { page: page } }));
  }

  document.querySelectorAll("[data-page]").forEach((el) => {
    el.addEventListener("click", () => go(el.dataset.page));
  });

  window.addEventListener("vexor:auth", (event) => {
    const detail = event.detail || {};
    if (!detail.user) {
      go("dashboard");
      return;
    }
    const active = document.querySelector(".side-item.active");
    const page = active ? active.dataset.page : "dashboard";
    if (!allowed(page)) go("dashboard");
    else go(page);
  });

  window.VexorNavigate = go;
})();
