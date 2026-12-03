import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { BarChart3, Boxes, MessagesSquare, Wallet } from "lucide-react";
import App from "./App";
import { BrandLogo } from "@/components/Logo";
import { ErrorBoundary } from "@/components/error-boundary";
import "./index.css";

type User = { id: string; email: string };
type AuthMode = "login" | "register" | "forgot";

const cabinetFeatures = [
  { title: "Продажи и продвижение", description: "Сравнивайте заказы по магазинам и товарам, смотрите расходы и ДРР рекламных кампаний.", icon: BarChart3 },
  { title: "Финансы", description: "Смотрите выручку и расходы по магазинам, разбирайте начисления и считайте себестоимость.", icon: Wallet },
  { title: "Товары и запасы", description: "Работайте с каталогом и ценами, проверяйте остатки и планируйте пополнение.", icon: Boxes },
  { title: "Покупатели и команда", description: "Открывайте отзывы, вопросы и чаты. Назначайте поручения из рабочих разделов.", icon: MessagesSquare },
];

function AuthScreen({ onAuthenticated, showOverview }: { onAuthenticated: (user: User) => void; showOverview: boolean }) {
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [invitingCompany, setInvitingCompany] = useState("");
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
      else setMessage(payload.message ?? "Проверьте почту.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка соединения с сервером.");
    } finally { setBusy(false); }
  }

  function changeMode(next: AuthMode) {
    setMode(next);
    setError("");
    setMessage("");
  }

  const title = mode === "login" ? "Вход в кабинет" : mode === "register" ? "Регистрация" : "Восстановление пароля";
  return <main className={showOverview ? "public-cabinet" : "public-cabinet public-cabinet-auth-only"}>
    <header className="public-cabinet-brand"><BrandLogo width={230} /></header>
    <div className="public-cabinet-hero">
      {showOverview && <section className="public-cabinet-intro">
        <h1>Управляйте магазинами Ozon и Wildberries из одного кабинета</h1>
        <p>Подключите магазины и смотрите, что заказывают, сколько выручки приносят продажи и какие товары пора пополнить.</p>
      </section>}
      <form className="public-cabinet-form" aria-labelledby="cabinet-auth-title" onSubmit={submit}>
        {showOverview ? <h2 id="cabinet-auth-title">{title}</h2> : <h1 id="cabinet-auth-title">{title}</h1>}
        {invitingCompany && <p>Вас приглашают в компанию «{invitingCompany}». Войдите или зарегистрируйтесь на адрес, на который пришло приглашение.</p>}
        {mode !== "forgot" && <div className="public-cabinet-auth-switch" aria-label="Вход и регистрация" role="group">
          <button type="button" className="btn" aria-pressed={mode === "login"} disabled={busy} onClick={() => changeMode("login")}>Войти</button>
          <button type="button" className="btn" aria-pressed={mode === "register"} disabled={busy} onClick={() => changeMode("register")}>Регистрация</button>
        </div>}
        <label>Электронная почта<input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>
        {mode !== "forgot" && <label>Пароль<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={12} maxLength={128} required value={password} onChange={e => setPassword(e.target.value)} /></label>}
        {mode === "register" && <small>Пароль от 12 символов. Для входа подтвердите почту по ссылке из письма.{invitingCompany && " Приглашение появится в кабинете после входа."}</small>}
        {mode === "forgot" && <small>Если аккаунт существует, мы отправим ссылку для восстановления пароля.</small>}
        {error && <p className="public-cabinet-form-error" role="alert">{error}</p>}
        {message && <p className="public-cabinet-form-success" role="status">{message}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? "Подождите…" : mode === "login" ? "Войти в кабинет" : mode === "forgot" ? "Отправить инструкцию" : "Создать аккаунт"}</button>
        {mode !== "register" && <button type="button" className="public-cabinet-auth-link" disabled={busy} onClick={() => changeMode(mode === "forgot" ? "login" : "forgot")}>{mode === "forgot" ? "Вернуться ко входу" : "Забыли пароль?"}</button>}
      </form>
    </div>
    {showOverview && <section className="public-cabinet-features" aria-labelledby="cabinet-features-title">
      <h2 id="cabinet-features-title">Что можно делать в кабинете</h2>
      <ul>{cabinetFeatures.map(({ title, description, icon: Icon }) => <li key={title}>
        <Icon size={21} aria-hidden="true" />
        <h3>{title}</h3>
        <p>{description}</p>
      </li>)}</ul>
    </section>}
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
  return <ErrorBoundary><App onLogout={logout} /></ErrorBoundary>;
}

createRoot(document.getElementById("root")!, {
  onCaughtError: (error, errorInfo) => console.error(error, errorInfo.componentStack),
}).render(<Root />);
