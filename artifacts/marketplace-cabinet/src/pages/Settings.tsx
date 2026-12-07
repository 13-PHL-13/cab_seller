import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { Eye, EyeOff, Info, X, Search, Download } from 'lucide-react';
import { loadSettings, saveSettings } from '@/data/settings';
import type { AppSettings, Profile } from '@/data/settings';
import ApiConnections from '@/components/ApiConnections';
import { useCollaboration } from '@/components/CollaborationProvider';
import { workspaceRequest } from '@/lib/collaboration-api';
import { formatApiError, getAiAssistantConfig, fetchAiModels, saveAiAssistantConfig, disconnectAiAssistant } from '@/lib/marketplace-api';

type Tab = 'api' | 'ai' | 'profile' | 'notifications';

const AI_PROVIDERS = [
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  { id: 'mistral', name: 'Mistral AI', baseUrl: 'https://api.mistral.ai/v1' },
  { id: 'custom', name: 'Другой OpenAI-совместимый провайдер', baseUrl: '' },
];

const emptyProfile: Profile = { name: '', email: '', company: '', inn: '' };
const sellerProfilePath = '/api/auth/seller-profile';

function SellerProfile() {
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState(emptyProfile);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void workspaceRequest<{ profile: Profile | null }>(sellerProfilePath, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setProfile(result.profile ?? emptyProfile);
        setDraft(result.profile ?? emptyProfile);
      }).catch(reason => { if (!controller.signal.aborted) setError(formatApiError(reason)); });
    return () => controller.abort();
  }, [retry]);
  const changed = profile && Object.keys(profile).some(key => draft[key as keyof Profile] !== profile[key as keyof Profile]);
  return <section className="card" style={{ maxWidth: 560 }} aria-labelledby="seller-profile-title">
    <h2 className="card-title" id="seller-profile-title">Профиль продавца</h2>
    <p className="card-sub">Данные для отчётов, привязанные к вашему аккаунту. Сохраните изменения, чтобы увидеть их на другом устройстве.</p>
    {error && <p role="alert">{error}</p>}
    {!profile ? error ? <button className="btn btn-card-action" type="button" onClick={() => setRetry(value => value + 1)}>Повторить загрузку</button>
      : <p role="status">Загружаем профиль…</p> : <form onSubmit={async event => {
      event.preventDefault();
      setBusy(true); setError(''); setStatus('');
      try {
        const result = await workspaceRequest<{ profile: Profile }>(sellerProfilePath, { method: 'PUT', body: JSON.stringify({ profile: draft }) });
        setProfile(result.profile); setDraft(result.profile); setStatus('Профиль сохранён.');
      } catch (reason) { setError(formatApiError(reason)); }
      finally { setBusy(false); }
    }}>
      {([
        ['name', 'Имя / ФИО', 120, 'Имя для подписей в отчётах.'],
        ['email', 'Контактная почта для отчётов', 254, 'Адрес для связи. Адрес входа через это поле не меняется.'],
        ['company', 'Организация', 160, 'Название организации в отчётах.'],
        ['inn', 'ИНН', 20, '10 цифр для организации или 12 для ИП и физлица.'],
      ] as const).map(([key, label, maxLength, help]) => <div className="field" key={key}>
        <label htmlFor={'seller-profile-' + key}>{label}</label>
        <input className="input" type={key === 'email' ? 'email' : 'text'} id={'seller-profile-' + key} maxLength={maxLength}
          inputMode={key === 'inn' ? 'numeric' : undefined} aria-describedby={'seller-profile-help-' + key}
          value={draft[key]} disabled={busy} onChange={event => {
            setDraft({ ...draft, [key]: event.target.value }); setStatus('');
          }} />
        <small className="card-sub" id={'seller-profile-help-' + key}>{help}</small>
      </div>)}
      <div className="header-actions">
        <button className="btn btn-primary" type="submit" disabled={!changed || busy}>{busy ? 'Сохраняем…' : 'Сохранить профиль'}</button>
        <button className="btn btn-outline" type="button" disabled={!changed || busy}
          onClick={() => { setDraft(profile); setError(''); setStatus('Изменения отменены.'); }}>Отменить изменения</button>
      </div>
      {status && <p role="status">{status}</p>}
    </form>}
  </section>;
}

export default function SettingsPage() {
  const sections = [
    { id: 'api', title: 'API-подключения', text: 'Подключённые магазины ВБ и Ozon' },
    { id: 'ai', title: 'ИИ-помощник', text: 'Провайдер и модель для чатов с ИИ' },
    { id: 'profile', title: 'Профиль', text: 'Настройки аккаунта' },
    { id: 'notifications', title: 'Уведомления', text: 'Параметры уведомлений' },
  ] as const satisfies ReadonlyArray<{ id: Tab; title: string; text: string }>;
  const query = new URLSearchParams(useSearch());
  const queryTab = query.get('section');
  const connect = query.get('connect');
  const tab = sections.find(item => item.id === queryTab)?.id;
  const { workspace } = useCollaboration();
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [aiConfig, setAiConfig] = useState({ baseUrl: '', apiKey: '', model: '', configured: false, apiKeyConfigured: false });
  const [aiProvider, setAiProvider] = useState('custom');
  const [aiModels, setAiModels] = useState<string[]>([]);
  const [aiSearch, setAiSearch] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiMessage, setAiMessage] = useState('');
  const [aiError, setAiError] = useState('');
  const [showAiKey, setShowAiKey] = useState(false);

  useEffect(() => {
    void getAiAssistantConfig().then((config) => {
      const provider = AI_PROVIDERS.find((item) => item.baseUrl && config.baseUrl.startsWith(item.baseUrl));
      setAiProvider(provider?.id ?? 'custom');
      setAiConfig((current) => ({ ...current, ...config }));
    }).catch((error) => setAiError(formatApiError(error)));
  }, []);

  const loadAiModels = async () => {
    setAiBusy(true); setAiError(''); setAiMessage('');
    try {
      const result = await fetchAiModels(aiConfig.baseUrl, aiConfig.apiKey);
      setAiModels(result.models);
      setAiMessage(`Загружено моделей: ${result.models.length}`);
    } catch (error) { setAiError(formatApiError(error)); }
    finally { setAiBusy(false); }
  };

  const saveAiConfig = async () => {
    setAiBusy(true); setAiError(''); setAiMessage('');
    try {
      const result = await saveAiAssistantConfig({ baseUrl: aiConfig.baseUrl, apiKey: aiConfig.apiKey, model: aiConfig.model });
      setAiConfig((current) => ({ ...current, ...result, apiKey: '' }));
      setAiMessage('Подключение ИИ-провайдера сохранено.');
    } catch (error) { setAiError(formatApiError(error)); }
    finally { setAiBusy(false); }
  };

  const removeAiConfig = async () => {
    setAiBusy(true); setAiError(''); setAiMessage('');
    try {
      await disconnectAiAssistant();
      setAiConfig({ baseUrl: '', apiKey: '', model: '', configured: false, apiKeyConfigured: false });
      setAiModels([]); setAiMessage('Подключение удалено.');
    } catch (error) { setAiError(formatApiError(error)); }
    finally { setAiBusy(false); }
  };

  const filteredAiModels = aiModels.filter((model) => model.toLowerCase().includes(aiSearch.trim().toLowerCase()));

  const update = (next: AppSettings) => {
    setSettings(next);
    saveSettings(next);
  };

  const toggleNotification = (key: keyof AppSettings['notifications']) => {
    update({
      ...settings,
      notifications: { ...settings.notifications, [key]: !settings.notifications[key] },
    });
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Подключения API</h1>
          <div className="subtitle">Управление подключениями и профилем</div>
        </div>
      </div>

      {!tab && sections.map(item => <section className="card" key={item.id}>
        <h2>{item.title}</h2><p className="card-sub">{item.text}</p>
        <Link className="btn btn-card-action" href={'/settings?section=' + item.id}>Открыть «{item.title}» →</Link>
      </section>)}
      {!tab && <section className="card">
        <h2>Состояние интеграций</h2><p className="card-sub">Последние загрузки и время следующих попыток</p>
        <Link className="btn btn-card-action" href="/settings/integrations">Открыть состояние интеграций →</Link>
      </section>}

      {tab === 'api' && <>
        <ApiConnections openPlatform={connect === 'ozon' || connect === 'wb' ? connect : undefined} />
        <Link href="/settings/integrations" className="btn btn-card-action">Открыть состояние интеграций</Link>
      </>}

      {tab === 'ai' && (
        <section className="card ai-settings-card">
          <div className="card-head">
            <div><h2 className="card-title">Подключение ИИ-помощника</h2><div className="card-sub">Выберите провайдера и модель для чата на дашборде</div></div>
            <span className={`badge ${aiConfig.configured ? 'badge-green' : ''}`}>{aiConfig.configured ? 'Подключено' : 'Не подключено'}</span>
          </div>
          <div className="info-banner"><Info size={17} /><div>Поддерживаются провайдеры с OpenAI-совместимым API и endpoint списка моделей <code>/models</code>. API-ключ хранится на сервере в зашифрованном виде.</div></div>
          <div className="field">
            <label htmlFor="ai-provider">Провайдер</label>
            <select id="ai-provider" className="input" value={aiProvider} onChange={(event) => {
              const selected = AI_PROVIDERS.find((provider) => provider.id === event.target.value)!;
              setAiProvider(selected.id);
              if (selected.baseUrl) setAiConfig((current) => ({ ...current, baseUrl: selected.baseUrl, model: '' }));
            }}>
              {AI_PROVIDERS.map((provider) => <option value={provider.id} key={provider.id}>{provider.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ai-base-url">Base URL</label>
            <input id="ai-base-url" className="input" type="url" placeholder="https://api.example.com/v1" value={aiConfig.baseUrl} onChange={(event) => setAiConfig((current) => ({ ...current, baseUrl: event.target.value, model: '' }))} />
          </div>
          <div className="field">
            <label htmlFor="ai-api-key">API-ключ {aiConfig.apiKeyConfigured && <span className="ai-key-saved">(ключ сохранён; оставьте пустым, чтобы не менять)</span>}</label>
            <div className="ai-key-input"><input id="ai-api-key" className="input" type={showAiKey ? 'text' : 'password'} autoComplete="new-password" placeholder={aiConfig.apiKeyConfigured ? '••••••••••••••••' : 'Введите API-ключ'} value={aiConfig.apiKey} onChange={(event) => setAiConfig((current) => ({ ...current, apiKey: event.target.value }))} /><button type="button" aria-label={showAiKey ? 'Скрыть API-ключ' : 'Показать API-ключ'} onClick={() => setShowAiKey((visible) => !visible)}>{showAiKey ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
          </div>
          <div className="ai-model-picker">
            <div className="field ai-model-search"><label htmlFor="ai-model-search">Модель</label><div><Search size={16} /><input id="ai-model-search" type="search" placeholder={aiModels.length ? 'Поиск в списке моделей…' : 'Сначала загрузите модели'} value={aiSearch} onChange={(event) => setAiSearch(event.target.value)} disabled={!aiModels.length} /></div></div>
            {aiModels.length > 0 && <div className="ai-model-list" role="listbox" aria-label="Модели провайдера">{filteredAiModels.length ? filteredAiModels.map((model) => <button type="button" role="option" aria-selected={aiConfig.model === model} className={aiConfig.model === model ? 'selected' : ''} key={model} onClick={() => setAiConfig((current) => ({ ...current, model }))}>{model}</button>) : <span>Совпадений нет</span>}</div>}
            {aiConfig.model && <div className="ai-selected-model">Выбрано: <strong>{aiConfig.model}</strong></div>}
          </div>
          {aiError && <div className="info-banner" role="alert" style={{ color: '#9b2c2c', borderColor: '#f2caca', background: '#fff5f5' }}>{aiError}</div>}
          {aiMessage && <div className="info-banner" role="status" style={{ color: '#176b58' }}>{aiMessage}</div>}
          <div className="ai-settings-actions">
            <button className="btn" onClick={() => void loadAiModels()} disabled={aiBusy || !aiConfig.baseUrl.trim()}><Download size={14} />{aiBusy ? 'Загрузка…' : 'Загрузить модели'}</button>
            <div><button className="btn btn-primary" onClick={() => void saveAiConfig()} disabled={aiBusy || !aiConfig.baseUrl.trim() || !aiConfig.model.trim() || (!aiConfig.apiKey.trim() && !aiConfig.apiKeyConfigured)}>{aiBusy ? 'Сохранение…' : 'Сохранить подключение'}</button>{aiConfig.configured && <button className="btn btn-danger btn-sm" onClick={() => void removeAiConfig()} disabled={aiBusy}><X size={13} />Отключить</button>}</div>
          </div>
        </section>
      )}

      {tab === 'profile' && <SellerProfile key={workspace?.currentUserId} />}

      {tab === 'notifications' && (
        <div className="card" style={{ maxWidth: 560 }}>
          <div className="card-head">
            <div>
              <h2 className="card-title">Уведомления</h2>
              <div className="card-sub">Что присылать в кабинет и на почту</div>
            </div>
          </div>
          <div className="notif-row">
            <div>
              <div className="t">Ежедневный отчёт о продажах</div>
              <div className="d">Сводка по выручке и заказам за вчера</div>
            </div>
            <label className="switch">
              <input type="checkbox" checked={settings.notifications.dailyReport} onChange={() => toggleNotification('dailyReport')} />
              <span className="track" />
            </label>
          </div>
          <div className="notif-row">
            <div>
              <div className="t">Низкие остатки</div>
              <div className="d">Предупреждение, когда осталось меньше 10 шт</div>
            </div>
            <label className="switch">
              <input type="checkbox" checked={settings.notifications.lowStock} onChange={() => toggleNotification('lowStock')} />
              <span className="track" />
            </label>
          </div>
          <div className="notif-row">
            <div>
              <div className="t">Новые отзывы</div>
              <div className="d">Уведомлять об отзывах и вопросах покупателей</div>
            </div>
            <label className="switch">
              <input type="checkbox" checked={settings.notifications.newReviews} onChange={() => toggleNotification('newReviews')} />
              <span className="track" />
            </label>
          </div>
          <div className="notif-row">
            <div>
              <div className="t">Выплаты</div>
              <div className="d">Статусы выплат и изменение баланса</div>
            </div>
            <label className="switch">
              <input type="checkbox" checked={settings.notifications.payouts} onChange={() => toggleNotification('payouts')} />
              <span className="track" />
            </label>
          </div>
          <div className="notif-row">
            <div>
              <div className="t">Изменение цен конкурентов</div>
              <div className="d">Когда цена на ваш товар меняется на площадке</div>
            </div>
            <label className="switch">
              <input type="checkbox" checked={settings.notifications.priceChanges} onChange={() => toggleNotification('priceChanges')} />
              <span className="track" />
            </label>
          </div>
        </div>
      )}
    </>
  );
}
