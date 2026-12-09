(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const state = { ready: false, user: null, busy: false, registerBusy: false, redeemBusy: false };

  const gate = $("auth-gate");
  const form = $("auth-form");
  const usernameInput = $("auth-username");
  const passwordInput = $("auth-password");
  const errorBox = $("auth-error");
  const submitButton = $("auth-submit");
  const logoutButton = $("auth-logout");
  const tabLogin = $("auth-tab-login");
  const tabRegister = $("auth-tab-register");
  const title = $("auth-title");
  const subtitle = $("auth-subtitle");
  const eyebrow = $("auth-eyebrow");
  const registerForm = $("auth-register");
  const registerUsername = $("auth-reg-username");
  const registerPassword = $("auth-reg-password");
  const registerConfirm = $("auth-reg-confirm");
  const registerError = $("auth-register-error");
  const registerSubmit = $("auth-register-submit");

  const redeemForm = $("redeem-form");
  const redeemKey = $("redeem-key");
  const redeemMsg = $("redeem-msg");
  const redeemSubmit = $("redeem-submit");
  const redeemLock = $("redeem-lock");
  const redeemOk = $("redeem-ok");

  function emit() {
    window.dispatchEvent(new CustomEvent("vexor:auth", {
      detail: { user: state.user, ready: state.ready }
    }));
  }

  async function api(path, options) {
    const config = Object.assign({ credentials: "same-origin", cache: "no-store", headers: {} }, options || {});
    config.headers = Object.assign({ Accept: "application/json" }, config.headers || {});
    if (config.body && typeof config.body !== "string") {
      config.headers["Content-Type"] = "application/json";
      config.body = JSON.stringify(config.body);
    }
    const response = await fetch(path, config);
    let data = null;
    try { data = await response.json(); } catch (e) { data = null; }
    if (!response.ok) {
      const error = new Error((data && data.error) || "Não foi possível concluir a operação.");
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data || {};
  }

  function isOwner() {
    return !!(state.user && state.user.role === "owner");
  }

  function downloadsUnlocked() {
    return !!(state.user && state.user.downloads && state.user.downloads.unlocked);
  }

  function canAccess(page) {
    if (!state.user) return false;
    if (page === "dashboard" || page === "help" || page === "redeem") return true;
    if (page === "downloads") return downloadsUnlocked();
    if (isOwner()) return ["customize", "config", "keys", "history"].indexOf(page) >= 0;
    return false;
  }

  function showError(message) {
    if (!errorBox) return;
    errorBox.textContent = message || "";
    errorBox.hidden = !message;
  }

  function showRegisterError(message) {
    if (!registerError) return;
    registerError.textContent = message || "";
    registerError.hidden = !message;
  }

  function setBusy(busy) {
    state.busy = busy;
    if (submitButton) {
      submitButton.disabled = busy;
      submitButton.textContent = busy ? "Entrando…" : "Entrar";
    }
  }

  function setRegisterBusy(busy) {
    state.registerBusy = busy;
    if (registerSubmit) {
      registerSubmit.disabled = busy;
      registerSubmit.textContent = busy ? "Criando conta…" : "Criar conta";
    }
  }

  function setAuthMode(mode) {
    const registering = mode === "register";
    if (form) form.hidden = registering;
    if (registerForm) registerForm.hidden = !registering;
    if (tabLogin) {
      tabLogin.classList.toggle("active", !registering);
      tabLogin.setAttribute("aria-selected", registering ? "false" : "true");
    }
    if (tabRegister) {
      tabRegister.classList.toggle("active", registering);
      tabRegister.setAttribute("aria-selected", registering ? "true" : "false");
    }
    if (title) title.textContent = registering ? "Criar sua conta" : "Entrar no painel";
    if (eyebrow) eyebrow.textContent = registering ? "NOVO CLIENTE" : "ACESSO DO CLIENTE";
    if (subtitle) {
      subtitle.textContent = registering
        ? "Cadastro gratuito, sem e-mail. Ative sua licença depois para liberar os downloads."
        : "Use sua conta local ou KeyAuth. Apenas usuário e senha.";
    }
    showError("");
    showRegisterError("");
  }

  function setGate(visible) {
    document.body.classList.remove("auth-pending");
    document.body.classList.toggle("auth-locked", visible);
    if (gate) gate.hidden = !visible;
    if (!visible) showError("");
  }

  function formatDate(iso) {
    try {
      const date = new Date(iso);
      if (isNaN(date.getTime())) return iso || "—";
      return date.toLocaleDateString("pt-BR") + " " + date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    } catch (e) {
      return iso || "—";
    }
  }

  function renderRedeem(user) {
    if (!redeemLock || !redeemOk) return;
    const license = user && user.license;
    const active = !!(license && license.status === "active");
    redeemLock.hidden = active;
    redeemOk.hidden = !active;
    if (active) {
      $("redeem-plan").textContent = license.plan || "default";
      $("redeem-expires").textContent = license.expiresAtIso ? formatDate(license.expiresAtIso) : "—";
      $("redeem-key-masked").textContent = license.keyMasked || "Conta KeyAuth";
      $("redeem-ok-text").textContent = "Sua licença foi validada. O canal de downloads está liberado.";
    }
    if (redeemMsg) redeemMsg.hidden = true;
    if (redeemKey) redeemKey.value = "";
  }

  function applyVisibility(user) {
    const owner = !!(user && user.role === "owner");
    const unlocked = !!(user && user.downloads && user.downloads.unlocked);
    document.querySelectorAll("[data-owner-only]").forEach((el) => { el.hidden = !owner; });
    document.querySelectorAll("[data-client-only]").forEach((el) => { el.hidden = owner || !user; });
    document.querySelectorAll("[data-download]").forEach((el) => { el.hidden = !(owner || unlocked); });
  }

  function setTopbarUser(user) {
    const name = $("topbar-user-name");
    const role = $("topbar-role");
    if (name) name.textContent = user ? (user.displayName || user.username || "Conta") : "—";
    if (role) {
      role.textContent = user ? (user.role === "owner" ? "Dono" : "Cliente") : "—";
      role.classList.toggle("owner", !!(user && user.role === "owner"));
    }
  }

  function applyUser(user) {
    state.user = user;
    state.ready = true;
    setTopbarUser(user);
    applyVisibility(user);
    renderRedeem(user);
    setGate(!user);
    emit();
  }

  function navigate(page) {
    if (typeof window.VexorNavigate === "function") {
      window.VexorNavigate(page);
      return;
    }
    const item = document.querySelector('.side-item[data-page="' + page + '"]');
    if (item) item.click();
  }

  async function fetchSession() {
    try {
      const data = await api("/api/auth/session");
      applyUser(data && data.authenticated && data.user ? data.user : null);
    } catch (error) {
      applyUser(null);
      showError("Não foi possível falar com o bridge local. Abra o painel pelo atalho Abrir painel Vexor.cmd.");
    }
  }

  async function login(event) {
    if (event) event.preventDefault();
    if (state.busy) return;
    const username = (usernameInput.value || "").trim();
    const password = passwordInput.value || "";
    if (!username || !password) {
      showError("Informe o usuário e a senha para entrar.");
      return;
    }
    showError("");
    setBusy(true);
    try {
      const data = await api("/api/auth/login", { method: "POST", body: { username, password } });
      if (!data || !data.user) throw new Error("Resposta inválida do bridge local.");
      passwordInput.value = "";
      applyUser(data.user);
      navigate("dashboard");
    } catch (error) {
      showError(error.message || "Usuário ou senha inválidos.");
      passwordInput.select();
    } finally {
      setBusy(false);
    }
  }

  async function createAccount(event) {
    if (event) event.preventDefault();
    if (state.registerBusy) return;
    const username = (registerUsername.value || "").trim();
    const password = registerPassword.value || "";
    const confirm = registerConfirm.value || "";
    if (!username || !password) {
      showRegisterError("Escolha um usuário e uma senha para criar a conta.");
      return;
    }
    if (!/^[A-Za-z0-9._-]{3,24}$/.test(username)) {
      showRegisterError("Use de 3 a 24 caracteres: letras, números, ponto, hífen ou sublinhado.");
      registerUsername.focus();
      return;
    }
    if (password.length < 6) {
      showRegisterError("A senha deve ter pelo menos 6 caracteres.");
      registerPassword.focus();
      return;
    }
    if (password !== confirm) {
      showRegisterError("As senhas não conferem.");
      registerConfirm.focus();
      return;
    }
    showRegisterError("");
    setRegisterBusy(true);
    try {
      const data = await api("/api/auth/register", { method: "POST", body: { username, password, confirm } });
      if (!data || !data.user) throw new Error("Resposta inválida do bridge local.");
      if (registerForm) registerForm.reset();
      applyUser(data.user);
      navigate("redeem");
      showRedeemMessage("Conta criada! Agora ative sua licença para liberar os downloads.", true);
    } catch (error) {
      showRegisterError(error.message || "Não foi possível criar a conta.");
      if (error.status === 409) registerUsername.select();
    } finally {
      setRegisterBusy(false);
    }
  }

  async function logout() {
    if (state.busy) return;
    setBusy(true);
    try { await api("/api/auth/logout", { method: "POST", body: {} }); } catch (error) { }
    state.user = null;
    window.location.reload();
  }

  function showRedeemMessage(message, ok, hide) {
    if (!redeemMsg) return;
    if (hide) { redeemMsg.hidden = true; return; }
    redeemMsg.textContent = message || "";
    redeemMsg.classList.toggle("ok", !!ok);
    redeemMsg.hidden = !message;
  }

  async function redeem(event) {
    if (event) event.preventDefault();
    if (state.redeemBusy) return;
    const key = (redeemKey.value || "").trim();
    if (!key) {
      showRedeemMessage("Cole sua licença KeyAuth para continuar.", false);
      redeemKey.focus();
      return;
    }
    state.redeemBusy = true;
    if (redeemSubmit) {
      redeemSubmit.disabled = true;
      redeemSubmit.textContent = "Validando…";
    }
    showRedeemMessage("", false, true);
    try {
      const data = await api("/api/auth/redeem", { method: "POST", body: { key } });
      if (!data || !data.user) throw new Error("Resposta inválida do bridge local.");
      applyUser(data.user);
      const license = data.user.license;
      if (license && license.status === "active") {
        showRedeemMessage("Licença validada com sucesso. Downloads liberados.", true);
        redeemKey.value = "";
        setTimeout(() => navigate("downloads"), 700);
      } else {
        showRedeemMessage("Licença reconhecida, mas está expirada. Renove para liberar os downloads.", false);
      }
    } catch (error) {
      if (error.status === 401) {
        applyUser(null);
        showError("Sua sessão expirou. Entre novamente.");
      } else {
        showRedeemMessage(error.message || "Não foi possível validar a licença.", false);
      }
    } finally {
      state.redeemBusy = false;
      if (redeemSubmit) {
        redeemSubmit.disabled = false;
        redeemSubmit.innerHTML = '<svg class="ic"><use href="#i-key"/></svg>Validar licença';
      }
    }
  }

  function bind() {
    if (form) form.addEventListener("submit", login);
    if (registerForm) registerForm.addEventListener("submit", createAccount);
    if (tabLogin) tabLogin.addEventListener("click", () => setAuthMode("login"));
    if (tabRegister) tabRegister.addEventListener("click", () => setAuthMode("register"));
    if (logoutButton) logoutButton.addEventListener("click", logout);
    if (redeemForm) redeemForm.addEventListener("submit", redeem);
    const goDownloads = $("redeem-go-downloads");
    if (goDownloads) goDownloads.addEventListener("click", () => navigate("downloads"));
    if (redeemKey) redeemKey.addEventListener("input", () => { if (redeemMsg) redeemMsg.hidden = true; });
    [registerUsername, registerPassword, registerConfirm].forEach((input) => {
      if (!input) return;
      input.addEventListener("input", () => { if (registerError && !registerError.hidden) showRegisterError(""); });
    });
  }

  window.VexorAuth = {
    get ready() { return state.ready; },
    get user() { return state.user; },
    isOwner,
    downloadsUnlocked,
    canAccess,
    refresh: fetchSession,
    login,
    createAccount,
    logout,
    redeem
  };

  bind();
  fetchSession();
})();
