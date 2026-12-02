import { useEffect, useRef, useState } from 'react';
import { Link, Route, Switch, useLocation, useSearch } from 'wouter';
import CollaborationProvider, { useCollaboration } from '@/components/CollaborationProvider';
import ChatsPage, { AiProvider, AiPanel, useAiWorkspace } from '@/components/AiWorkspace';
import { ArrowLeft, BarChart3, ChevronDown, CircleUserRound, LayoutGrid, LifeBuoy, LogOut, Menu, Settings, Store, Wallet, Package, UsersRound, ListTodo, Sparkles, Megaphone, MessagesSquare, Boxes, ShieldCheck, Bell, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BrandLogo } from '@/components/Logo';
import DashboardPage from '@/pages/Dashboard';
import MarketplacesPage from '@/pages/Marketplaces';
import MarketplaceDetailPage from '@/pages/MarketplaceDetail';
import ProductsPage from '@/pages/Products';
import Promotion from '@/pages/Promotion';
import Inbox from '@/pages/Inbox';
import Inventory from '@/pages/Inventory';
import InventorySupply from '@/pages/InventorySupply';
import Finance from '@/pages/Finance';
import Quality from '@/pages/Quality';
import StoreEvents, { IntegrationStatus } from '@/pages/StoreEvents';
import { UnitPage } from '@/pages/Commerce';
import StoreCatalog from '@/pages/StoreCatalog';
import OzonPlacement from '@/pages/OzonPlacement';
import { SalesAbcXyzPage, SalesProductPage } from '@/pages/SalesDetails';
import ProductDocuments from '@/pages/ProductDocuments';
import SettingsPage from '@/pages/Settings';
import NotFoundPage from '@/pages/NotFound';
import TeamPage from '@/pages/Team';
import TasksPage from '@/pages/Tasks';
import SupportPage from '@/pages/Support';
import { SupportRegistry, SupportUserPage } from '@/pages/SupportRegistry';
import { getWorkspace, switchCompany } from '@/lib/workspace-api';
import { getMarketplaceStores } from '@/lib/marketplace-api';
import type { Workspace } from '@/lib/workspace-api';
import { ErrorBoundary } from '@/components/error-boundary';
import { parentPage } from '@/lib/parent-page';
import './index.css';

type NavItem = {
  label: string;
  icon: LucideIcon;
  href?: string;
  sections?: string[];
  aliases?: string[];
};

const MAIN_NAV: NavItem[] = [
  { href: '/', label: 'Дашборд', icon: LayoutGrid, sections: ['dashboard'], aliases: ['/dashboard'] },
  { href: '/sales', label: 'Продажи', icon: BarChart3, sections: ['analytics'] },
  { href: '/promotion', label: 'Продвижение и акции', icon: Megaphone, sections: ['funnel'] },
  { href: '/inbox', label: 'Отзывы и чаты', icon: MessagesSquare, sections: ['inbox'] },
  { href: '/products', label: 'Товары', icon: Package, sections: ['products'] },
  { href: '/inventory', label: 'Запасы и поставки', icon: Boxes, sections: ['inventory'] },
  { href: '/finance', label: 'Финансы', icon: Wallet, sections: ['finance'] },
  { href: '/quality', label: 'Качество и штрафы', icon: ShieldCheck, sections: ['quality'] },
  { href: '/events', label: 'События магазинов', icon: Bell, sections: ['events'] },
];

const SERVICE_NAV: NavItem[] = [
  { href: '/settings', label: 'Подключения API', icon: Settings, sections: ['settings'] },
  { href: '/team', label: 'Компания и команда', icon: UsersRound },
  { href: '/tasks', label: 'Поручения', icon: ListTodo, sections: ['tasks'] },
  { href: '/chats', label: 'Чаты с ИИ', icon: Sparkles, sections: ['dashboard'] },
  { href: '/marketplaces', label: 'Маркетплейсы', icon: Store, sections: ['marketplaces'], aliases: ['/marketplace'] },
];

const SUB_NAV: Record<string, ReadonlyArray<readonly [string, string]>> = {
  '/': [['#orders-chart', 'Заказы'], ['#orders-breakdown', 'Заказы по площадкам'], ['#finance-summary', 'Сводка по финансам'], ['#stores-section', 'По магазинам']],
  '/sales': [['#orders-chart', 'Динамика заказов'], ['#orders-breakdown', 'Заказы по магазинам'], ['#sales-top-products', 'Самые продаваемые товары'],
    ['#sales-products', 'Продажи по товарам'], ['#returns', 'Отмены и возвраты'], ['#sales-abc-xyz', 'ABC/XYZ-анализ'], ['#sales-geography', 'География продаж'],
    ['#sales-delivery', 'Доставка и самовывоз'], ['#all-orders', 'Все заказы']],
  '/promotion': [['/promotion/campaigns', 'Продвижение'], ['/promotion/actions', 'Акции'], ['/promotion/search', 'Поисковые запросы'], ['/promotion/funnel', 'Воронка ВБ']],
  '/inbox': [['/inbox/feedbacks', 'Отзывы ВБ'], ['/inbox/questions', 'Вопросы ВБ'], ['/inbox/chats', 'Чаты ВБ']],
  '/products': [['/products/prices', 'Цены'], ['/products/archive', 'Архив и корзина'], ['/products/documents', 'Документы'], ['/products/minimum', 'Минимальные цены']],
  '/inventory': [['#inventory-overview', 'Обзор'], ['#inventory-stock', 'Остатки'], ['#inventory-supplies', 'Поставки'], ['#inventory-warehouses', 'Склады и фулфилмент'],
    ['#inventory-rates', 'Тарифы логистики'], ['#inventory-removal', 'Вывоз и списания']],
  '/finance': [['#finance-overview', 'Обзор и прибыль'], ['#finance-accruals', 'Начисления и удержания'], ['#finance-balance', 'Баланс, выплаты и сверка'],
    ['#finance-cost', 'Себестоимость и собственные расходы'], ['#finance-unit', 'Юнит-экономика и минимальная цена'], ['#finance-documents', 'Документы и отчёты']],
  '/quality': [['/quality?source=rating', 'Рейтинги Ozon'], ['/quality?source=index', 'Индекс ошибок Ozon'], ['/quality?source=measurements', 'Замеры ВБ'],
    ['/quality?source=penalties', 'Надбавки ВБ'], ['/quality?source=blocked', 'Блокировки ВБ']],
  '/events': [['/events?tab=notices', 'Важное от площадок'], ['/events?tab=orders', 'Статусы заказов']],
  '/settings': [['/settings/integrations', 'Состояние интеграций']],
  '/team': [['#team-companies', 'Мои компании'], ['#team-members', 'Участники']],
  '/tasks': [['/tasks', 'Активные'], ['/tasks?view=archive', 'Архив']],
};

const MOBILE_NAVIGATION = '(max-width: 900px)';

function AccountMenu({ onLogout }: { onLogout: () => void }) {
  const [location] = useLocation();
  const section = [...MAIN_NAV, ...SERVICE_NAV].find(item => item.href === location || (item.href && item.href !== '/' && location.startsWith(item.href + '/')))?.label;
  const supportLink = section ? '/support?' + new URLSearchParams({ section }) : '/support';
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  return <details className="account-menu" ref={details}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.stopPropagation();
        event.currentTarget.open = false;
        trigger.current?.focus();
      }
    }}>
    <summary className="btn" ref={trigger}>
      <CircleUserRound size={18} aria-hidden="true" />
      Аккаунт
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="account-menu-panel">
      <Link href={supportLink} className="btn" onClick={() => { if (details.current) details.current.open = false; }}><LifeBuoy size={16} aria-hidden="true" /> Поддержка</Link>
      <button type="button" className="btn" onClick={onLogout}><LogOut size={16} aria-hidden="true" /> Выйти</button>
    </div>
  </details>;
}

function Workspace({ children, onLogout }: { children: React.ReactNode; onLogout: () => void }) {
  const collaboration = useCollaboration();
  const receivedCount = collaboration.tasks.filter(task => task.assigneeUserId === collaboration.workspace?.currentUserId && !['completed','archived'].includes(task.status)).length;
  const [location] = useLocation();
  const search = useSearch();
  const backLink = parentPage(location, search);
  const previousPath = useRef(location);
  const browserBack = useRef(false);
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_NAVIGATION).matches);
  const [open, setOpen] = useState(false);
  const { allowed: aiAllowed, panelOpen, setPanelOpen } = useAiWorkspace();
  const requestedPanel = panelOpen ? 'assistant' : open ? 'navigation' : undefined;
  const activePanel = mobile ? requestedPanel : undefined;
  const navigationButton = useRef<HTMLButtonElement>(null);
  const assistantButton = useRef<HTMLButtonElement>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [stores, setStores] = useState<Array<{ id: number; marketplace: string; storeName: string }>>([]);
  const [activeStoreId, setActiveStoreId] = useState(() => localStorage.getItem('navigator-active-store-id') ?? '');
  useEffect(() => {
    const query = window.matchMedia(MOBILE_NAVIGATION);
    const resize = (event: MediaQueryListEvent) => {
      setMobile(event.matches);
      setOpen(false);
      setPanelOpen(false);
    };
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, [setPanelOpen]);
  useEffect(() => {
    setOpen(false);
    setPanelOpen(false);
  }, [location, setPanelOpen]);
  useEffect(() => {
    const restore = () => { browserBack.current = true; requestAnimationFrame(() => { browserBack.current = false; }); };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    const changedPage = previousPath.current !== location;
    previousPath.current = location;
    const hash = window.location.hash.slice(1);
    if (!hash || hash.length > 100) {
      if (changedPage && !browserBack.current && !new URLSearchParams(search).has('block')) window.scrollTo(0, 0);
      return;
    }
    const target = () => {
      const element = document.getElementById(hash);
      element?.scrollIntoView({ block: 'start' });
      return Boolean(element);
    };
    if (target()) return;
    const main = document.querySelector('main');
    if (!main) return;
    const observer = new MutationObserver(() => { if (target()) observer.disconnect(); });
    observer.observe(main, { childList: true, subtree: true });
    const stop = window.setTimeout(() => observer.disconnect(), 5000);
    return () => { observer.disconnect(); window.clearTimeout(stop); };
  }, [location, search]);
  useEffect(() => {
    if (activePanel) {
      document.querySelector<HTMLButtonElement>(`#workspace-${activePanel} .mobile-panel-close`)?.focus({ preventScroll: true });
    }
  }, [activePanel]);

  function closePanel() {
    const opener = activePanel === 'assistant' ? assistantButton : navigationButton;
    setOpen(false);
    setPanelOpen(false);
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    void getWorkspace().then(setWorkspace).catch(() => undefined);
    void getMarketplaceStores().then((result) => {
      setStores(result.stores);
      const selected = localStorage.getItem('navigator-active-store-id') ?? '';
      if (selected && !result.stores.some((store) => String(store.id) === selected)) {
        localStorage.removeItem('navigator-active-store-id'); setActiveStoreId('');
      }
    }).catch(() => undefined);
  }, []);
  async function changeCompany(companyId: string) {
    try { await switchCompany(companyId); window.location.reload(); } catch { window.alert('Не удалось переключить компанию. Обновите страницу и попробуйте снова.'); }
  }
  const currentMember = workspace?.members.find((member) => member.userId === workspace.currentUserId);
  useEffect(() => {
    const refreshStores = () => {
      void getMarketplaceStores().then(result => {
        setStores(result.stores);
        const selected = localStorage.getItem('navigator-active-store-id');
        if (selected && !result.stores.some(store => String(store.id) === selected)) {
          localStorage.removeItem('navigator-active-store-id'); setActiveStoreId('');
        }
      }).catch(() => undefined);
    };
    const changeStore=()=>setActiveStoreId(localStorage.getItem('navigator-active-store-id')??'');
    window.addEventListener('dashboard-store-changed',changeStore);
    window.addEventListener('marketplace-stores-updated', refreshStores);
    return () => {window.removeEventListener('dashboard-store-changed',changeStore);window.removeEventListener('marketplace-stores-updated', refreshStores);};
  }, []);
  const elevated = workspace?.role === 'owner' || workspace?.role === 'admin';
  const renderNav = (items: NavItem[]) => items
    .filter(({ sections }) => !sections || !workspace || elevated || sections.some(section => currentMember?.sections.includes(section)))
    .map(({ href, aliases, label, icon: Icon }) => {
      const active = [href, ...(aliases ?? [])].some(path => path === location || (path && path !== '/' && location.startsWith(path + '/')));
      const content = <><Icon size={17} aria-hidden="true" />{label}{href === '/tasks' && <span className="task-count">{receivedCount}</span>}</>;
      if (!href) return <span key={label} className="nav-item nav-item-unavailable" aria-disabled="true">{content}</span>;
      const items = active ? SUB_NAV[href]?.filter(([to]) => !['#finance-summary', '#stores-section'].includes(to) || elevated || currentMember?.canSeeFinance) : undefined;
      const onNavigate = () => setOpen(false);
      return <div key={href} className="sidebar-branch">
        <Link href={href} className={`nav-item${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} onClick={onNavigate}>{content}</Link>
        {items?.length ? <ul className="sidebar-subnav" aria-label={label + ' · подразделы'}>{items.map(([to, title]) => <li key={to}>
          {to.startsWith('#') && (location === href || (href === '/' && location.startsWith('/dashboard/')))
            ? <a href={to} onClick={onNavigate}>{title}</a>
            : <Link href={to.startsWith('#') ? href + to : to} onClick={onNavigate}>{title}</Link>}
        </li>)}</ul> : null}
      </div>;
    });
  return (
    <div className="app" data-mobile-panel={activePanel} onKeyDown={(event) => {
      if (event.key === 'Escape' && activePanel && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        closePanel();
      }
    }}>
      <div className="mobile-controls" inert={!!activePanel}>
        <button ref={navigationButton} type="button" className="mobile-panel-open" aria-controls="workspace-navigation"
          aria-expanded={activePanel === 'navigation'} onClick={() => { setPanelOpen(false); setOpen(true); }}>
          <Menu size={18} aria-hidden="true" />Меню
        </button>
        <button ref={assistantButton} type="button" className="mobile-panel-open" aria-controls="workspace-assistant"
          aria-expanded={activePanel === 'assistant'} onClick={() => { setOpen(false); setPanelOpen(true); }}>
          <Sparkles size={18} aria-hidden="true" />{aiAllowed ? 'ИИ и поручения' : 'Поручения'}
        </button>
      </div>
      {activePanel && <div className="mobile-panel-backdrop" aria-hidden="true" onClick={closePanel} />}
      <aside id="workspace-navigation" className={`sidebar${activePanel === 'navigation' ? ' open' : ''}`}
        role={activePanel === 'navigation' ? 'dialog' : undefined} aria-modal={activePanel === 'navigation' || undefined}
        aria-label="Меню кабинета">
        <div className="brand brand-approved">
          {!workspace || elevated || currentMember?.sections.includes('dashboard') ? (
            <Link href="/" className="brand-home-link" aria-label="Навигатор продаж — на дашборд" onClick={() => setOpen(false)}>
              <BrandLogo width={222} />
            </Link>
          ) : <BrandLogo width={222} />}
          <button type="button" className="mobile-panel-close" aria-label="Закрыть левое меню" onClick={closePanel}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <nav className="sidebar-main-nav" aria-label="Разделы кабинета">
          {renderNav(MAIN_NAV)}
        </nav>
        <nav className="sidebar-bottom-nav" aria-label="Управление кабинетом">
          {renderNav(SERVICE_NAV)}
        </nav>
        <div className="sidebar-footer">© 2026 Навигатор продаж</div>
      </aside>
      <main className="main" inert={!!activePanel}>
        <div className="app-topbar">
          {backLink && <Link href={backLink} className="btn btn-outline app-back-link"><ArrowLeft size={16} aria-hidden="true" /> Назад</Link>}
          <div className="account-bar">{workspace && workspace.companies.length > 1 && <select aria-label="Активная компания" value={workspace.activeCompanyId} onChange={(event) => void changeCompany(event.target.value)}>{workspace.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</select>}{stores.length > 0 && location !== '/' && !location.startsWith('/dashboard/') && location !== '/sales' && location !== '/promotion/funnel' && <select aria-label="Фильтр по магазину" value={activeStoreId} onChange={(event) => { const id = event.target.value; if (id) localStorage.setItem('navigator-active-store-id', id); else localStorage.removeItem('navigator-active-store-id'); setActiveStoreId(id); window.location.reload(); }}><option value="">Все магазины</option>{stores.map((store) => <option key={store.id} value={store.id}>{store.storeName} · {store.marketplace === 'ozon' ? 'Ozon' : 'Wildberries'}</option>)}</select>}<AccountMenu onLogout={onLogout} /></div>
        </div>
        {children}
      </main>
      <AiPanel mobileOpen={activePanel === 'assistant'} onClose={closePanel} />
    </div>
  );
}

export default function App({ onLogout }: { onLogout: () => void }) {
  return <ErrorBoundary><CollaborationProvider><AiProvider><Workspace onLogout={onLogout}><Switch>
    <Route path="/"><DashboardPage /></Route>
    <Route path="/dashboard/:storeId">{({ storeId }) => <DashboardPage key={storeId} storeId={storeId} />}</Route>
    <Route path="/sales"><DashboardPage view="sales" /></Route>
    <Route path="/sales/products" component={SalesProductPage} />
    <Route path="/sales/abc-xyz" component={SalesAbcXyzPage} />
    <Route path="/inbox"><Inbox /></Route>
    <Route path="/inbox/feedbacks"><Inbox tab="feedbacks" /></Route>
    <Route path="/inbox/questions"><Inbox tab="questions" /></Route>
    <Route path="/inbox/chats"><Inbox tab="chats" /></Route>
    <Route path="/promotion"><Promotion /></Route>
    <Route path="/promotion/campaigns/:storeId/:campaignId">{({ storeId, campaignId }) => <Promotion key={storeId + ':' + campaignId} view="campaigns" storeId={storeId} campaignId={campaignId} />}</Route>
    <Route path="/promotion/campaigns/:storeId">{({ storeId }) => <Promotion key={storeId} view="campaigns" storeId={storeId} />}</Route>
    <Route path="/promotion/campaigns"><Promotion view="campaigns" /></Route>
    <Route path="/promotion/actions/:storeId/:actionId">{({ storeId, actionId }) => <Promotion key={storeId + ':' + actionId} view="actions" storeId={storeId} actionId={actionId} />}</Route>
    <Route path="/promotion/actions/:storeId">{({ storeId }) => <Promotion key={storeId} view="actions" storeId={storeId} />}</Route>
    <Route path="/promotion/actions"><Promotion view="actions" /></Route>
    <Route path="/promotion/search"><Promotion view="search" /></Route>
    <Route path="/promotion/funnel"><DashboardPage view="funnel" /></Route>
    <Route path="/marketplaces" component={MarketplacesPage} />
    <Route path="/marketplace/:id" component={MarketplaceDetailPage} />
    <Route path="/products"><StoreCatalog /></Route>
    <Route path="/inventory" component={Inventory} />
    <Route path="/inventory/supply/:id">{({ id }) => <InventorySupply key={id} id={id} />}</Route>
    <Route path="/finance" component={Finance} />
    <Route path="/quality" component={Quality} />
    <Route path="/events" component={StoreEvents} />
    <Route path="/settings/integrations" component={IntegrationStatus} />
    <Route path="/finance/unit" component={UnitPage} />
    <Route path="/inventory/ozon-placement/:storeId">{({ storeId }) => <OzonPlacement key={storeId} storeId={storeId} />}</Route>
    <Route path="/products/prices/:storeId/:sellerSku">{({ storeId, sellerSku }) => <StoreCatalog view="history" storeId={storeId} sellerSku={sellerSku} />}</Route>
    <Route path="/products/prices"><StoreCatalog view="prices" /></Route>
    <Route path="/products/archive"><StoreCatalog view="archive" /></Route>
    <Route path="/products/documents/brands"><ProductDocuments brands /></Route>
    <Route path="/products/documents"><ProductDocuments /></Route>
    <Route path="/products/minimum/:storeId/:sellerSku">{({ storeId, sellerSku }) => <StoreCatalog view="minimum" storeId={storeId} sellerSku={sellerSku} />}</Route>
    <Route path="/products/minimum"><StoreCatalog view="minimum" /></Route>
    <Route path="/products/new"><ProductsPage newProduct /></Route>
    <Route path="/products/card/:productId">{({ productId }) => <ProductsPage key={productId} productId={productId} />}</Route>
    <Route path="/settings" component={SettingsPage} />
    <Route path="/team" component={TeamPage} />
    <Route path="/tasks" component={TasksPage} />
    <Route path="/support" component={SupportPage} />
    <Route path="/support/users" component={SupportRegistry} />
    <Route path="/support/users/:userId">{({ userId }) => <SupportUserPage key={userId} userId={userId} />}</Route>
    <Route path="/chats" component={ChatsPage} />
    <Route path="/invitations/accept" component={TeamPage} />
    <Route component={NotFoundPage} />
  </Switch></Workspace></AiProvider></CollaborationProvider></ErrorBoundary>;
}
