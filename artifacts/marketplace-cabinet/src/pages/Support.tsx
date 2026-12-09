import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearch } from 'wouter';
import { LifeBuoy } from 'lucide-react';
import { SupportViews } from './SupportRegistry';
import { SupportFeedbackForm } from './SupportFeedback';
import { type SupportShare, type SupportView, supportRequest, formatSupportDate } from '../lib/support-api';
import { formatMoscowDateTime } from '../lib/format';
import './support.css';

type SupportShareStatus = { canViewUsers: boolean; screenshot: SupportShare | null; views: SupportView[] };
const diagnosticProblems: Record<string, string> = {
  subscription: "Ограничение подписки", credential: "Подключение отклонено", permission: "Недостаточно прав",
  "rate-limit": "Лимит запросов", transport: "Сетевой сбой", provider: "Ошибка источника",
};

function DiagnosticDraft({ query }: { query: URLSearchParams }) {
  const source = query.get("source") ?? "";
  const problem = query.get("problem") ?? "";
  const observedAt = query.get("at") ?? "";
  const [consent, setConsent] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  if (cleared || !/^[a-z][a-z0-9-]{1,60}$/.test(source)
    || !Object.hasOwn(diagnosticProblems, problem) || !Number.isFinite(Date.parse(observedAt))) return null;
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !consent || sent) return;
    setBusy(true);
    setError("");
    try {
      const result = await supportRequest<{ id: string }>("/diagnostics", {
        method: "POST", body: JSON.stringify({ source, problem, observedAt, consent }),
      });
      setSent(result.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Ошибка отправки диагностики."); }
    finally { setBusy(false); }
  }
  return <section className="card support-card">
    <h2>Черновик для поддержки</h2>
    <dl><dt>Раздел</dt><dd>Состояние интеграций</dd><dt>Источник</dt><dd>{source}</dd>
      <dt>Состояние</dt><dd>{diagnosticProblems[problem]}</dd><dt>Сведения подготовлены</dt><dd>{formatMoscowDateTime(observedAt)}</dd></dl>
    {sent ? <p role="status">Диагностика отправлена · {sent}</p> : <form className="support-form" onSubmit={send}>
      <label><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
        Передать указанные сведения в поддержку</label>
      <div className="header-actions">
        <button className="btn btn-primary" type="submit" disabled={!consent || busy}>Отправить диагностику</button>
        <button className="btn btn-outline" type="button" disabled={busy} onClick={() => setCleared(true)}>Очистить черновик</button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>}
  </section>;
}

export default function SupportPage() {
  const search = useSearch();
  const source = new URLSearchParams(search).get('section') ?? '';
  const [data, setData] = useState<SupportShareStatus | null>(null);
  const [section, setSection] = useState(source.slice(0, 100));
  const [description, setDescription] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [fileError, setFileError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [time, setTime] = useState(Date.now);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    supportRequest<SupportShareStatus>('', { signal: controller.signal }).then(setData)
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!photo) { setPreview(null); return; }
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  useEffect(() => {
    if (!data?.screenshot?.active) return;
    const update = () => setTime(Date.now());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [data?.screenshot]);

  async function share(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !photo || !consent) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const encoded = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
        reader.readAsDataURL(photo);
      });
      const screenshot = await supportRequest<SupportShare>('/screenshots', {
        method: 'POST', body: JSON.stringify({ section, description, screenshot: encoded, consent }),
      });
      setData(current => current && { ...current, screenshot });
      setDescription('');
      setPhoto(null);
      if (input.current) input.current.value = '';
      setConsent(false);
      setNotice('Снимок доступен поддержке в течение 24 часов.');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  async function revoke() {
    if (!data?.screenshot?.active) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await supportRequest(`/screenshots/${data.screenshot.id}`, { method: 'DELETE' });
      setData(current => current && { ...current, screenshot: null });
      setNotice('Доступ к снимку закрыт.');
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const remaining = data?.screenshot?.active ? Math.ceil((Date.parse(data.screenshot.expiresAt) - time) / 60_000) : 0;
  const active = remaining > 0;
  return <div className="support-page">
    <header className="support-heading"><div><h1>Поддержка</h1><p>Сообщите о проблеме, предложите улучшение или передайте снимок экрана.</p></div>
      {data?.canViewUsers && <Link href="/support/users" className="btn btn-primary support-users-link">Реестр пользователей и активность →</Link>}
    </header>
    {error && <p role="alert" className="support-error">{error}</p>}
    {notice && <p role="status" className="support-notice">{notice}</p>}
    <DiagnosticDraft key={search} query={new URLSearchParams(search)} />
    <SupportFeedbackForm key={'feedback:' + search} query={new URLSearchParams(search)} />
    <div className="support-columns">
      <section className="card support-card" aria-labelledby="support-report-title">
        <h2 id="support-report-title"><LifeBuoy size={19} aria-hidden="true" /> Снимок для поддержки</h2>
        <form className="support-form" onSubmit={share}>
          <label>Раздел<input className="input" maxLength={100} required value={section} onChange={event => setSection(event.target.value)} /></label>
          <label>Что произошло<textarea className="input" rows={3} maxLength={500} required value={description} onChange={event => setDescription(event.target.value)} /></label>
          <label>Снимок экрана в PNG до 2 МБ<input ref={input} type="file" accept="image/png,.png"
            aria-invalid={!!fileError} aria-describedby={fileError ? 'support-file-error' : undefined} onChange={event => {
            const file = event.target.files?.[0] ?? null;
            setConsent(false);
            if (file && (file.size > 2 * 1024 * 1024 || !/\.png$/i.test(file.name))) {
              setFileError(file.size > 2 * 1024 * 1024 ? 'Размер снимка превышает 2 МБ.' : 'Выберите снимок в формате PNG.');
              setPhoto(null); event.currentTarget.value = ''; return;
            }
            setFileError(''); setError(''); setPhoto(file);
          }} /></label>
          {fileError && <p id="support-file-error" className="support-error" role="alert">{fileError}</p>}
          {photo && <p className="support-file-name">{photo.name}</p>}
          {preview && <details className="section-data-action" open>
            <summary>Что увидит поддержка</summary>
            <dl className="support-properties">
              <dt>Раздел</dt><dd>{section.trim() || 'Укажите раздел'}</dd>
              <dt>Доступ</dt><dd>Сотрудники поддержки</dd>
              <dt>Срок</dt><dd>24 часа с момента передачи</dd>
            </dl>
            <img className="support-preview" src={preview} alt="Снимок, который увидит поддержка" />
            <p className="support-muted">Если на снимке видны пароли, ключи или данные покупателей, закройте их и выберите исправленное изображение.</p>
          </details>}
          <label className="support-consent"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} required />
            Разрешаю поддержке открыть этот снимок в течение 24 часов.
          </label>
          <button className="btn btn-primary" disabled={!data || !photo || !consent || busy}>
            {busy ? 'Подождите…' : active ? 'Заменить снимок' : 'Передать снимок'}
          </button>
        </form>
      </section>
      <section className="card support-card" aria-labelledby="support-access-title">
        <h2 id="support-access-title">Доступ к снимку</h2>
        {active && data?.screenshot ? <>
          <p><strong>{data.screenshot.section}</strong></p>
          <p className="support-muted">Открыт до {formatSupportDate(data.screenshot.expiresAt)}.
            Осталось {remaining >= 60 ? Math.floor(remaining / 60) + ' ч ' + remaining % 60 + ' мин' : remaining + ' мин'}.</p>
          <button className="btn" disabled={busy} onClick={() => void revoke()}>Отозвать доступ</button>
        </> : <p className="support-muted">Активного доступа нет.</p>}
        <h3>История просмотров</h3>
        <SupportViews views={data?.views ?? []} />
      </section>
    </div>
  </div>;
}
