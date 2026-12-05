import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { PublicCabinetLanding } from "@/components/PublicCabinetLanding";
import { BrandLogo } from "@/components/Logo";
import { ErrorBoundary } from "@/components/error-boundary";
import "./index.css";

type User = { id: string; email: string };
type AuthMode = "login" | "register" | "forgot";
const App = lazy(() => import("./App"));

function AuthScreen({ onAuthenticated, showOverview }: { onAuthenticated: (user: User) => void; showOverview: boolean }) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [invitingCompany, setInvitingCompany] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (window.location.pathname !== "/invitations/accept") return;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) return;
    const controller = new AbortController();
    void fetch("/api/auth/invitation-preview", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    }).then(async response => {
      if (response.ok) setInvitingCompany((await response.json()).companyName);
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const endpoint = mode === "forgot" ? "forgot-password" : mode;
      const response = await fetch(`/api/auth/${endpoint}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Не удалось выполнить запрос.");
      if (mode === "login") onAuthenticated(payload.user);
      else if (mode === "register") setMessage(
        "Проверьте почту " + email.trim() + ". Откройте письмо, подтвердите адрес по ссылке и войдите в кабинет.",
      );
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

  const title = mode === "login" ? "Вход в кабинет" : mode === "register" ? "Регистрация" : "Восстановление пароля";
  const form = <form id="cabinet-auth" ref={formRef} className="public-cabinet-form" aria-labelledby="cabinet-auth-title" onSubmit={submit}>
        {showOverview ? <h2 id="cabinet-auth-title">{title}</h2> : <h1 id="cabinet-auth-title">{title}</h1>}
        {invitingCompany && <p>Вас приглашают в компанию «{invitingCompany}». Войдите или зарегистрируйтесь на адрес, на который пришло приглашение.</p>}
        {mode !== "forgot" && <div className="public-cabinet-auth-switch" aria-label="Вход и регистрация" role="group">
          <button type="button" className="btn" aria-pressed={mode === "login"} disabled={busy} onClick={() => changeMode("login")}>Войти</button>
          <button type="button" className="btn" aria-pressed={mode === "register"} disabled={busy} onClick={() => changeMode("register")}>Регистрация</button>
        </div>}
        <label>Электронная почта<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        {mode !== "forgot" && <div className="public-cabinet-password">
          <label htmlFor="cabinet-auth-password">Пароль</label>
          <div className="public-cabinet-password-row">
            <input id="cabinet-auth-password" type={showPassword ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)}
              aria-describedby={mode === "register" ? "cabinet-auth-password-help" : undefined} />
            <button type="button" className="btn btn-outline" aria-controls="cabinet-auth-password" aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>
              {showPassword ? "Скрыть" : "Показать"}<span className="sr-only"> пароль</span>
            </button>
          </div>
          {mode === "register" && <small id="cabinet-auth-password-help">От 12 до 128 символов. Для входа подтвердите почту по ссылке из письма.{invitingCompany && " Приглашение появится в кабинете после входа."}</small>}
        </div>}
        {mode === "forgot" && <small>Если аккаунт существует, мы отправим ссылку для восстановления пароля.</small>}
        {error && <p className="public-cabinet-form-error" role="alert">{error}</p>}
        {message && <p className="public-cabinet-form-success" role="status">{message}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Подождите…" : mode === "login" ? "Войти в кабинет" : mode === "forgot" ? "Отправить инструкцию" : "Создать аккаунт"}</button>
        {mode !== "register" && <button type="button" className="public-cabinet-auth-link" disabled={busy} onClick={() => changeMode(mode === "forgot" ? "login" : "forgot")}>{mode === "forgot" ? "Вернуться ко входу" : "Забыли пароль?"}</button>}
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
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Не удалось изменить пароль.");
      setMessage(payload.message ?? "Пароль изменён.");
      window.history.replaceState({}, "", "/");
    } catch (err) { setError(err instanceof Error ? err.message : "Ошибка соединения."); }
    finally { setBusy(false); }
  }
  return <div className="empty-state" style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24 }}>
    <form onSubmit={submit} style={{ width: "min(100%, 420px)", padding: 32, borderRadius: 16, background: "var(--card, #fff)", display: "grid", gap: 16 }}>
      <h1>Новый пароль</h1>
      <label style={{ display: "grid", gap: 6 }}>Пароль (не менее 12 символов)<input type="password" minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
      <button className="btn btn-primary" disabled={busy || !token}>{busy ? "Сохранение…" : "Сохранить пароль"}</button>
      <a href="/">Вернуться ко входу</a>
    </form>
  </div>;
}

function Root() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifyMessage, setVerifyMessage] = useState("");
  const [verifyError, setVerifyError] = useState("");

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token");
    if (window.location.pathname === "/verify-email" && token) {
      fetch("/api/auth/verify-email", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      }).then(async response => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? "Не удалось подтвердить email.");
        setVerifyMessage(payload.message ?? "Email подтверждён. Теперь войдите.");
        window.history.replaceState({}, "", "/");
      }).catch(err => setVerifyError(err instanceof Error ? err.message : "Ошибка подтверждения."))
        .finally(() => setLoading(false));
      return;
    }
    fetch("/api/auth/me", { credentials: "include" })
      .then(async response => response.ok ? (await response.json()).user as User : null)
      .then(setUser).catch(() => setUser(null)).finally(() => setLoading(false));
  }, []);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
    setUser(null);
  }

  if (loading) return <div className="empty-state">Загрузка личного кабинета…</div>;
  if (window.location.pathname === "/reset-password") return <ResetPasswordScreen />;
  if (!user) return <><AuthScreen onAuthenticated={setUser} showOverview={window.location.pathname === "/" && !verifyMessage && !verifyError} />{(verifyMessage || verifyError) && <div role="status" style={{ position: "fixed", bottom: 20, left: 20, right: 20, textAlign: "center" }}>{verifyError || verifyMessage}</div>}</>;
  return <ErrorBoundary><Suspense fallback={<div className="empty-state" role="status">Открываем личный кабинет…</div>}>
    <App onLogout={logout} />
  </Suspense></ErrorBoundary>;
}

createRoot(document.getElementById("root")!, {
  onCaughtError: (error, errorInfo) => console.error(error, errorInfo.componentStack),
}).render(<Root />);
