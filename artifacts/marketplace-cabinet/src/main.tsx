import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { PublicCabinetLanding } from "@/components/PublicCabinetLanding";
import { BrandLogo } from "@/components/Logo";
import { ErrorBoundary } from "@/components/error-boundary";
import "./public-base.css";

type User = { id: string; email: string };
type AuthMode = "login" | "register" | "forgot" | "verify";
const App = lazy(() => import("./App"));

function AuthScreen({ onAuthenticated, showOverview, initialMode = "login", verification }: {
  onAuthenticated: (user: User) => void; showOverview: boolean; initialMode?: AuthMode;
  verification?: { message: string; error?: boolean };
}) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [invitingCompany, setInvitingCompany] = useState("");
  const [invitationNotice, setInvitationNotice] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!showOverview) return;
    performance.mark("navigator-landing-ready");
    const target = window.location.hash;
    if (target === "#cabinet-auth" || target === "#cabinet-report") {
      const section = document.getElementById(target.slice(1));
      section?.scrollIntoView({ block: "start" });
      (target === "#cabinet-auth" ? section?.querySelector("input") : section)?.focus({ preventScroll: true });
      if (target === "#cabinet-report") performance.mark("navigator-demo-open");
    }
  }, [showOverview]);
  useEffect(() => {
    if (window.location.pathname !== "/invitations/accept") return;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) return;
    const controller = new AbortController();
    void fetch("/api/auth/invitation-preview", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    }).then(async response => {
      if (response.ok) setInvitingCompany((await response.json()).companyName);
      else if (response.status === 404) setInvitationNotice("Ссылка приглашения больше не действует. Войдите, чтобы проверить входящие приглашения.");
      else setInvitationNotice("Не удалось проверить приглашение. После входа откройте входящие приглашения в кабинете.");
    }).catch(() => {
      if (!controller.signal.aborted) setInvitationNotice("Не удалось проверить приглашение. После входа откройте входящие приглашения в кабинете.");
    });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const endpoint = mode === "forgot" ? "forgot-password" : mode === "verify" ? "resend-verification" : mode;
      const response = await fetch(`/api/auth/${endpoint}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Не удалось выполнить запрос.");
      if (mode === "login") onAuthenticated(payload.user);
      else if (mode === "register") {
        localStorage.setItem("navigator-first-report-pending", "1");
        setMessage("Откройте ссылку из письма, чтобы подтвердить почту. " + (payload.message ?? "Проверьте почту и папку «Спам»."));
      }
      else setMessage(payload.message ?? "Проверьте почту.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка соединения с сервером.");
    } finally { setBusy(false); }
  }

  function changeMode(next: AuthMode) {
    setMode(next);
    setShowPassword(false);
    setError("");
    setMessage("");
  }

  function openForm(next: "login" | "register") {
    if (busy) return;
    changeMode(next);
    formRef.current?.scrollIntoView({ block: "start" });
    formRef.current?.querySelector("input")?.focus({ preventScroll: true });
  }

  const title = { login: "Вход в кабинет", register: "Регистрация", forgot: "Восстановление пароля", verify: "Новое письмо подтверждения" }[mode];
  const action = { login: "Войти в кабинет", register: "Создать аккаунт", forgot: "Отправить инструкцию", verify: "Отправить новое письмо" }[mode];
  const form = <form id="cabinet-auth" ref={formRef} className="public-cabinet-form" aria-labelledby="cabinet-auth-title" onSubmit={submit}>
        {showOverview ? <h2 id="cabinet-auth-title">{title}</h2> : <h1 id="cabinet-auth-title">{title}</h1>}
        {verification && <p className={verification.error ? "public-cabinet-form-error" : "public-cabinet-form-success"}
          role={verification.error ? "alert" : "status"}>{verification.message}</p>}
        {invitingCompany && <p>Вас приглашают в компанию «{invitingCompany}». Войдите или зарегистрируйтесь на адрес, на который пришло приглашение.</p>}
        {invitationNotice && <p role="status">{invitationNotice}</p>}
        {(mode === "login" || mode === "register") && <div className="public-cabinet-auth-switch" aria-label="Вход и регистрация" role="group">
          <button type="button" className="btn" aria-pressed={mode === "login"} disabled={busy} onClick={() => changeMode("login")}>Войти</button>
          <button type="button" className="btn" aria-pressed={mode === "register"} disabled={busy} onClick={() => changeMode("register")}>Регистрация</button>
        </div>}
        <label>Электронная почта<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        {mode !== "forgot" && <div className="public-cabinet-password">
          <label htmlFor="cabinet-auth-password">Пароль</label>
          <div className="public-cabinet-password-row">
            <input id="cabinet-auth-password" type={showPassword ? "text" : "password"} autoComplete={mode === "register" ? "new-password" : "current-password"} minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)}
              aria-describedby={mode === "register" ? "cabinet-auth-password-help" : undefined} />
            <button type="button" className="btn btn-outline" aria-controls="cabinet-auth-password" aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>
              {showPassword ? "Скрыть" : "Показать"}<span className="sr-only"> пароль</span>
            </button>
          </div>
          {mode === "register" && <small id="cabinet-auth-password-help">От 12 до 128 символов. Для входа подтвердите почту по ссылке из письма.{invitingCompany && " Приглашение появится в кабинете после входа."}</small>}
        </div>}
        {mode === "forgot" && <small>Если аккаунт существует, мы отправим ссылку для восстановления пароля.</small>}
        {mode === "verify" && <small>Укажите адрес и пароль, которые вы ввели при регистрации.</small>}
        {error && <p className="public-cabinet-form-error" role="alert">{error}</p>}
        {message && <p className="public-cabinet-form-success" role="status">{message}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Подождите…" : action}</button>
        {mode !== "register" && <button type="button" className="public-cabinet-auth-link" disabled={busy} onClick={() => changeMode(mode === "login" ? "forgot" : "login")}>{mode === "login" ? "Забыли пароль?" : "Вернуться ко входу"}</button>}
        {(mode === "login" || mode === "register" && message) && <button type="button" className="public-cabinet-auth-link" disabled={busy}
          onClick={() => changeMode("verify")}>Запросить письмо подтверждения</button>}
  </form>;

  if (showOverview) return <PublicCabinetLanding authForm={form} authBusy={busy} openForm={openForm} />;
  return <main className="public-cabinet public-cabinet-auth-only">
    <header className="public-cabinet-brand"><BrandLogo width={230} /></header>
    <div className="public-cabinet-hero">{form}</div>
  </main>;
}


function ResetPasswordScreen() {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [renew, setRenew] = useState(!token);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 400) setRenew(true);
        throw new Error(payload.error ?? "Не удалось изменить пароль.");
      }
      setMessage(payload.message ?? "Пароль изменён.");
      window.history.replaceState({}, "", "/");
    } catch (err) { setError(err instanceof Error ? err.message : "Ошибка соединения."); }
    finally { setBusy(false); }
  }
  return <div className="empty-state" style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
    <form onSubmit={submit} style={{ width: "min(100%, 420px)", padding: 32, borderRadius: 16, background: "var(--card, #fff)", display: "grid", gap: 16 }}>
      <h1>Новый пароль</h1>
      {!token && !message && <p role="alert">Для смены пароля откройте ссылку из письма или запросите новую.</p>}
      {!message && <label style={{ display: "grid", gap: 6 }}>Пароль (не менее 12 символов)<input type="password" autoComplete="new-password" minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)} /></label>}
      {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
      {!message && token && <button className="btn btn-primary" disabled={busy}>{busy ? "Сохранение…" : "Сохранить пароль"}</button>}
      {renew && !message && <a href="/?auth=forgot">Запросить новую ссылку</a>}
      <a href="/">Вернуться ко входу</a>
    </form>
  </div>;
}

function Root() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkError, setCheckError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [verification, setVerification] = useState<{ message: string; error?: boolean }>();
  const signedIn = useRef(false);

  useEffect(() => {
    const page = window.location.pathname;
    const token = new URLSearchParams(window.location.search).get("token");
    const controller = new AbortController();
    setLoading(true);
    setCheckError("");
    async function check() {
      if (page === "/reset-password") return;
      if (page === "/verify-email") {
        if (!token) {
          setVerification({ message: "Для подтверждения откройте ссылку из письма или запросите новое.", error: true });
          return;
        }
        const response = await fetch("/api/auth/verify-email", {
          method: "POST", credentials: "include", signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        if (!response.ok && response.status !== 400) throw new Error();
        const payload = await response.json();
        if (controller.signal.aborted) return;
        setVerification(response.ok
          ? { message: payload.message ?? "Почта подтверждена. Теперь можно войти." }
          : { message: payload.error ?? "Ссылка подтверждения устарела. Запросите новое письмо.", error: true });
        window.history.replaceState({}, "", response.ok ? "/" : "/verify-email");
        return;
      }
      const response = await fetch("/api/auth/me", { credentials: "include", signal: controller.signal });
      if (response.status === 403) {
        if (!controller.signal.aborted && !signedIn.current) setCheckError("Для аккаунта пока недоступна компания. Если вам выдали доступ, повторите проверку.");
        return;
      }
      if (!response.ok && response.status !== 401) throw new Error();
      const activeUser = response.ok ? (await response.json()).user as User : null;
      if (!controller.signal.aborted && !signedIn.current) setUser(activeUser);
    }
    void check().catch(() => {
      if (!controller.signal.aborted && !signedIn.current) setCheckError(page === "/verify-email"
        ? "Не удалось подтвердить почту из-за сбоя сервиса. Повторите попытку."
        : "Не удалось проверить вход из-за сбоя сервиса. Повторите попытку.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    setUser(null);
  }

  const path = window.location.pathname;
  const requestedAuth = new URLSearchParams(window.location.search).get("auth");
  const recovery = requestedAuth === "forgot";
  const showOverview = path === "/" && !verification && !recovery;
  if (path === "/reset-password") return <ResetPasswordScreen />;
  if (showOverview && !user) return <>
    {checkError && <div className="info-banner" role="alert">{checkError}{" "}
      <button className="btn btn-outline" type="button" onClick={() => setAttempt(value => value + 1)}>Повторить проверку</button>
    </div>}
    <AuthScreen showOverview initialMode={requestedAuth === "register" ? "register" : "login"} onAuthenticated={activeUser => {
      signedIn.current = true;
      setUser(activeUser);
      setCheckError("");
    }} />
  </>;
  if (loading && !signedIn.current) return <div className="empty-state" role="status">Загрузка личного кабинета…</div>;
  if (checkError) return <main className="public-cabinet public-cabinet-auth-only">
    <header className="public-cabinet-brand"><BrandLogo width={230} /></header>
    <div className="public-cabinet-hero"><div className="public-cabinet-form">
      <p role="alert">{checkError}</p>
      <button className="btn btn-primary" type="button" onClick={() => setAttempt(value => value + 1)}>Повторить проверку</button>
    </div></div>
  </main>;
  if (!user) {
    return <AuthScreen onAuthenticated={setUser} showOverview={false}
      initialMode={verification?.error ? "verify" : recovery ? "forgot" : "login"} verification={verification} />;
  }
  return <ErrorBoundary><Suspense fallback={<div className="empty-state" role="status">Открываем личный кабинет…</div>}>
    <App onLogout={logout} />
  </Suspense></ErrorBoundary>;
}

createRoot(document.getElementById("root")!, {
  onCaughtError: (error, errorInfo) => console.error(error, errorInfo.componentStack),
}).render(<Root />);

requestAnimationFrame(() => requestAnimationFrame(() => {
  const fontStyles = document.querySelector<HTMLLinkElement>("#navigator-font");
  if (fontStyles) {
    fontStyles.href = fontStyles.dataset.href ?? "";
    fontStyles.rel = "stylesheet";
  }
}));
