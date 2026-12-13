import { createContext, Fragment, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react';
import './index.css';
import { Link, Redirect, Route, Switch, useLocation, useSearch } from 'wouter';
import CollaborationProvider, { useCollaboration } from '@/components/CollaborationProvider';
import { InvitationLink, InvitationProvider, ReceivedInvitations } from "@/components/InvitationInbox";
import WorkspaceActivity from "@/components/WorkspaceActivity";
import ChatsPage, { AiProvider, AiPanel, useAiWorkspace } from '@/components/AiWorkspace';
import { ArrowLeft, BarChart3, ChevronDown, CircleUserRound, LayoutGrid, LifeBuoy, LogOut, Menu, Settings, Wallet, Package, UsersRound, ListTodo, Sparkles, Megaphone, MessagesSquare, Boxes, ShieldCheck, Bell, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BrandLogo } from '@/components/Logo';
import DashboardPage from '@/pages/Dashboard';
import { sectionForEngagement, useSupportEngagement } from '@/lib/support-engagement';
import Inventory from '@/pages/Inventory';
import { SalesAbcXyzPage, SalesProductPage, SalesReportPage } from '@/pages/SalesDetails';
import NotFoundPage from '@/pages/NotFound';
import TasksPage from '@/pages/Tasks';
import { switchCompany } from '@/lib/workspace-api';
import { getMarketplaceStores } from '@/lib/marketplace-api';
import PageControls from '@/components/PageControls';

import { ErrorBoundary } from '@/components/error-boundary';
import { parentPage } from '@/lib/parent-page';
import { supportRequest } from '@/lib/support-api';
import { EMPTY_SUB_NAV, isSidebarPath, SUB_NAV, useCurrentSubsection } from '@/components/sidebar-navigation';
import './index.css';

const ProductsPage = lazy(() => import('@/pages/Products'));
const Promotion = lazy(() => import('@/pages/Promotion'));
const Inbox = lazy(() => import('@/pages/Inbox'));
const InventorySupply = lazy(() => import('@/pages/InventorySupply'));
const Finance = lazy(() => import('@/pages/Finance'));
const Quality = lazy(() => import('@/pages/Quality'));
const StoreEvents = lazy(() => import('@/pages/StoreEvents'));
const IntegrationStatus = lazy(() => import('@/pages/StoreEvents').then(module => ({ default: module.IntegrationStatus })));
const UnitPage = lazy(() => import('@/pages/Commerce').then(module => ({ default: module.UnitPage })));
const StoreCatalog = lazy(() => import('@/pages/StoreCatalog'));
const WbPhotoTests = lazy(() => import('@/pages/WbPhotoTests'));
const ProductBarcodes = lazy(() => import('@/pages/ProductBarcodes'));
const OzonPlacement = lazy(() => import('@/pages/OzonPlacement'));
const ProductDocuments = lazy(() => import('@/pages/ProductDocuments'));
const SettingsPage = lazy(() => import('@/pages/Settings'));
const TeamPage = lazy(() => import('@/pages/Team'));
const SupportPage = lazy(() => import('@/pages/Support'));
const SupportRegistry = lazy(() => import('@/pages/SupportRegistry').then(module => ({ default: module.SupportRegistry })));
const SupportHealth = lazy(() => import('@/pages/SupportRegistry').then(module => ({ default: module.SupportHealth })));
const SupportUserPage = lazy(() => import('@/pages/SupportRegistry').then(module => ({ default: module.SupportUserPage })));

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
  { href: '/products', label: 'Товары и цены', icon: Package, sections: ['products'] },
  { href: '/inventory', label: 'Запасы и поставки', icon: Boxes, sections: ['inventory'] },
  { href: '/finance', label: 'Финансы', icon: Wallet, sections: ['finance'] },
  { href: '/quality', label: 'Качество и штрафы', icon: ShieldCheck, sections: ['quality'] },
  { href: '/events', label: 'События магазинов', icon: Bell, sections: ['events'] },
];

const SERVICE_NAV: NavItem[] = [
  { href: '/settings', label: 'Подключения API', icon: Settings, sections: ['settings'] },
  { href: '/team', label: 'Компания и команда', icon: UsersRound },
  { href: '/tasks', label: 'Поручения', icon: ListTodo, sections: ['tasks'] },
  { href: '/chats', label: 'Чаты с ИИ', icon: Sparkles },
];

const MOBILE_NAVIGATION = '(max-width: 900px)';

function AccountMenu({ onLogout }: { onLogout: () => void }) {
  const [location] = useLocation();
  const section = [...MAIN_NAV, ...SERVICE_NAV].find(item => item.href === location || (item.href && item.href !== '/' && location.startsWith(item.href + '/')))?.label;
  const topic = sectionForEngagement(location) ?? 'other';
  const supportLink = '/support?' + new URLSearchParams({ topic, ...(section ? { section } : {}) });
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
      <Link href="/team?section=access" className="btn" onClick={() => { if (details.current) details.current.open = false; }}>Мой доступ</Link>
      <InvitationLink />
      <Link href={supportLink} className="btn" onClick={() => { if (details.current) details.current.open = false; }}><LifeBuoy size={16} aria-hidden="true" /> Поддержка</Link>
      <Link href={supportLink + '&kind=idea'} className="btn" onClick={() => { if (details.current) details.current.open = false; }}>Предложить улучшение</Link>
      <button type="button" className="btn" onClick={onLogout}><LogOut size={16} aria-hidden="true" /> Выйти</button>
    </div>
  </details>;
}

const PageSpeedContext = createContext<{ start: number; section: string | null } | null>(null);

function ReportPageSpeed() {
  const page = useContext(PageSpeedContext);
  useEffect(() => {
    if (!page?.section || document.hidden) return;
    let paint = 0;
    const beforePaint = requestAnimationFrame(() => {
      paint = requestAnimationFrame(() => {
        const milliseconds = Math.round(performance.now() - page.start);
        if (!document.hidden && milliseconds > 0 && milliseconds <= 30_000) void supportRequest('/page-speed', {
          method: 'POST', keepalive: true, body: JSON.stringify({ section: page.section, milliseconds }),
        }).catch(() => undefined);
      });
    });
    return () => { cancelAnimationFrame(beforePaint); cancelAnimationFrame(paint); };
  }, [page]);
  return null;
}

function Workspace({ children, onLogout }: { children: React.ReactNode; onLogout: () => void }) {
  const collaboration = useCollaboration();
  const receivedCount = collaboration.tasks.filter(task => task.assigneeUserId === collaboration.workspace?.currentUserId && !['completed','archived'].includes(task.status)).length;
  const [location, navigate] = useLocation();
  useSupportEngagement(location);
  const helpHref = '/support?' + new URLSearchParams({ topic: sectionForEngagement(location) ?? 'other' });
  const search = useSearch();
  const backLink = parentPage(location, search);
  const pageParams = new URLSearchParams(search);
  const pageQuery = location === '/events' ? pageParams.get('tab') : location === '/quality' ? pageParams.get('source')
    : location === '/inventory' || location === '/finance' || location === '/settings' || location === '/team' ? pageParams.get('section')
    : location === '/tasks' ? pageParams.get('view') : undefined;
  const pageKey = location + (pageQuery ? ':' + pageQuery : '');
  const pageSpeed = useMemo(() => ({ start: performance.now(), section: sectionForEngagement(location) }), [pageKey, location]);
  const previousPath = useRef(pageKey);
  const browserBack = useRef(false);
  const [mobile, setMobile] = useState(() => window.matchMedia(MOBILE_NAVIGATION).matches);
  const [open, setOpen] = useState(false);
  const { panelOpen, setPanelOpen } = useAiWorkspace();
  const requestedPanel = panelOpen ? 'assistant' : open ? 'navigation' : undefined;
  const activePanel = mobile ? requestedPanel : undefined;
  const navigationButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const assistantButton = useRef<HTMLButtonElement>(null);
  const workspace = collaboration.workspace;
  const [stores, setStores] = useState<Array<{ id: number; marketplace: string; storeName: string }>>([]);
  const [activeStoreId, setActiveStoreId] = useState(() => localStorage.getItem('navigator-active-store-id') ?? '');
  const storeInQuery = /^\/(?:finance|inventory|promotion\/search|sales\/(?:products|abc-xyz|report\/[^/]+)|products(?:\/(?:catalog|prices|archive|minimum|documents(?:\/brands)?))?)$/.test(location);
  const promotionStoreView = location === '/promotion' || location === '/promotion/campaigns' ? '/promotion/campaigns'
    : location === '/promotion/actions' ? location : undefined;
  const promotionPeriod = pageParams.get('period') === 'previous' ? '?period=previous' : '';
  const displayedStoreId = promotionStoreView ? '' : storeInQuery ? pageParams.get('store') ?? activeStoreId : activeStoreId;
  const pinnedRoute = /^\/(dashboard|promotion\/(?:campaigns|actions)|inventory\/ozon-placement|products\/(?:prices|minimum))\/(\d+)(?:\/|$)/.exec(location);
  const pinnedStore = pinnedRoute ? stores.find(store => String(store.id) === pinnedRoute[2]) : undefined;
  const pinnedParent = pinnedRoute?.[1] === 'dashboard' ? '/' : pinnedRoute ? '/' + pinnedRoute[1] : '';
  const showGlobalStore = stores.length > 0 && location !== '/' && !location.startsWith('/dashboard/')
    && location !== '/sales' && location !== '/promotion/funnel' && location !== '/products/barcodes' && !pinnedRoute;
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
  }, [pageKey, setPanelOpen]);
  useEffect(() => {
    const restore = () => { browserBack.current = true; requestAnimationFrame(() => { browserBack.current = false; }); };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  useEffect(() => {
    const changedPage = previousPath.current !== pageKey;
    previousPath.current = pageKey;
    const hash = window.location.hash.slice(1);
    if (!hash || hash.length > 100) {
      if (changedPage && !browserBack.current && !new URLSearchParams(search).has('block')) {
        if (window.matchMedia(MOBILE_NAVIGATION).matches) window.scrollTo(0, 0);
        else main.current?.scrollTo(0, 0);
      }
      return;
    }
    const target = () => {
      const element = document.getElementById(hash);
      element?.scrollIntoView({ block: 'start' });
      return Boolean(element);
    };
    if (target()) return;
    const container = main.current;
    if (!container) return;
    const observer = new MutationObserver(() => { if (target()) observer.disconnect(); });
    observer.observe(container, { childList: true, subtree: true });
    const stop = window.setTimeout(() => observer.disconnect(), 5000);
    return () => { observer.disconnect(); window.clearTimeout(stop); };
  }, [pageKey, search]);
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
  const branch = [...MAIN_NAV, ...SERVICE_NAV].find(item =>
    [item.href, ...(item.aliases ?? [])].some(path => path && isSidebarPath(location, path)));
  const canSeeFinance = elevated || Boolean(currentMember?.canSeeFinance);
  const canShowNavItem = ({ href, sections }: NavItem) => !workspace || elevated || ((href !== '/finance' || canSeeFinance) &&
    (!sections || sections.some(section => currentMember?.sections.includes(section))));
  const canManageAi = workspace?.aiPilot === true;
  const subsections = useMemo(() => {
    const entries = branch?.href ? SUB_NAV[branch.href] : undefined;
    return entries?.filter(([href]) =>
      (canManageAi || href !== '/settings?section=ai') &&
      (elevated || href !== '/team?section=invitations') &&
      (canSeeFinance || !['#finance-summary', '#stores-section'].includes(href))) ?? EMPTY_SUB_NAV;
  }, [branch?.href, canManageAi, canSeeFinance, elevated]);
  const currentSubsection = useCurrentSubsection(subsections, location, search, main);
  useEffect(() => {
    const panel = sidebar.current;
    if (!panel || activePanel === 'assistant') return;
    const selected = panel.querySelector<HTMLElement>('.sidebar-subnav [aria-current]') ?? panel.querySelector<HTMLElement>('.nav-item.active');
    if (!selected) return;
    if (activePanel === 'navigation') panel.querySelector<HTMLElement>('.nav-item.active')?.focus({ preventScroll: true });
    const panelBounds = panel.getBoundingClientRect();
    const stickyHeader = panel.querySelector(mobile && activePanel !== 'navigation' ? '.mobile-rail-toolbar' : '.brand-approved');
    const top = panelBounds.top + (stickyHeader?.getBoundingClientRect().height ?? 0);
    const { top: start, bottom } = selected.getBoundingClientRect();
    if (start < top) panel.scrollTop -= top - start + 4;
    else if (bottom > panelBounds.bottom) panel.scrollTop += bottom - panelBounds.bottom + 4;
  }, [branch?.href, currentSubsection, mobile, activePanel]);
  const renderNav = (items: NavItem[]) => items
    .filter(canShowNavItem)
    .map(({ href, aliases, label, icon: Icon }) => {
      const active = [href, ...(aliases ?? [])].some(path => path && isSidebarPath(location, path));
      const content = <><Icon size={17} aria-hidden="true" /><span className="sidebar-label">{label}</span>{href === '/tasks' && collaboration.loaded && <span className="task-count">{receivedCount}</span>}</>;
      if (!href) return <span key={label} className="nav-item nav-item-unavailable" aria-disabled="true">{content}</span>;
      const onNavigate = () => setOpen(false);
      const campaignStores = href === '/promotion' && stores.length > 0 && <ul className="sidebar-subnav sidebar-campaign-stores" aria-label="Кампании по магазинам">
        {stores.map(store => {
          const target = '/promotion/campaigns/' + store.id;
          return <li key={store.id}><Link href={target + promotionPeriod} onClick={onNavigate}
            aria-current={isSidebarPath(location, target) ? 'page' : undefined}>
            {(store.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + store.storeName}
          </Link></li>;
        })}
      </ul>;
      return <div key={href} className="sidebar-branch">
        <Link href={href} className={`nav-item${active ? ' active' : ''}`} title={label}
          aria-label={href === '/tasks' && receivedCount ? label + ' · ' + receivedCount : label}
          aria-current={active ? 'page' : undefined} onClick={onNavigate}>{content}</Link>
        {active && subsections.length > 0 && <ul className="sidebar-subnav" aria-label={label + ' · подразделы'}>
          {subsections.map(([to, title, SubIcon]) => {
            const anchor = to.startsWith('#');
            const current = to === currentSubsection ? (anchor ? 'location' : 'page') : undefined;
            const item = <><SubIcon size={16} aria-hidden="true" /><span className="sidebar-label">{title}</span></>;
            const linkProps = { title, 'aria-label': title, 'aria-current': current as 'page' | 'location' | undefined, onClick: onNavigate };
            const [targetPath, targetSearch] = to.split('?');
            const preserve = href === '/inventory' || href === '/finance' || href === '/quality'
              ? ['store', 'platform'] : href === '/promotion' ? ['period'] : href === '/inbox' ? ['store'] : [];
            const targetParams = new URLSearchParams(targetSearch);
            for (const name of preserve) {
              const value = pageParams.get(name);
              if (value !== null && !targetParams.has(name)) targetParams.set(name, value);
            }
            const target = !anchor && targetParams.size ? targetPath + '?' + targetParams : to;
            return <li key={to}>
              {anchor && (location === href || (href === '/' && location.startsWith('/dashboard/')))
                ? <a href={to} {...linkProps}>{item}</a>
                : <Link href={anchor ? href + to : target} {...linkProps}>{item}</Link>}
              {to === '/promotion/campaigns' && campaignStores}
            </li>;
          })}
        </ul>}
        {!active && campaignStores}
      </div>;
    });
  return (
    <div className="app" data-mobile-panel={activePanel} data-store-promotion={/^\/promotion\/(campaigns|actions)\/\d+/.test(location) || undefined} onKeyDown={(event) => {
      if (event.key === 'Escape' && activePanel && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        closePanel();
      }
    }}>
      <div className="mobile-controls" inert={!!activePanel}>
        <Link href={helpHref} className="mobile-panel-open workspace-help-link" aria-label="Поддержка" title="Поддержка">
          <LifeBuoy size={18} aria-hidden="true" />
        </Link>
        <button ref={assistantButton} type="button" className="mobile-panel-open" aria-controls="workspace-assistant"
          aria-expanded={activePanel === 'assistant'} onClick={() => { setOpen(false); setPanelOpen(true); }}>
          <Sparkles size={18} aria-hidden="true" />ИИ и поручения
        </button>
        {mobile && <WorkspaceActivity />}
      </div>
      {activePanel && <div className="mobile-panel-backdrop" aria-hidden="true" onClick={closePanel} />}
      <aside ref={sidebar} id="workspace-navigation" className={`sidebar${activePanel === 'navigation' ? ' open' : ''}`}
        role={activePanel === 'navigation' ? 'dialog' : undefined} aria-modal={activePanel === 'navigation' || undefined}
        aria-label="Меню кабинета" inert={activePanel === 'assistant'}>
        <div className="mobile-rail-toolbar">
          <button ref={navigationButton} type="button" className="mobile-rail-toggle" aria-controls="workspace-navigation"
            aria-label="Развернуть меню кабинета" title="Развернуть меню кабинета"
            aria-expanded={activePanel === 'navigation'} onClick={() => { setPanelOpen(false); setOpen(true); }}>
            <Menu size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="brand brand-approved">
          {!workspace || elevated || currentMember?.sections.includes('dashboard') ? (
            <Link href="/" className="brand-home-link" aria-label="Навигатор продаж — на дашборд" onClick={() => setOpen(false)}>
              <BrandLogo width={222} />
            </Link>
          ) : <BrandLogo width={222} />}
          <button type="button" className="mobile-panel-close window-close" aria-label="Закрыть левое меню" onClick={closePanel}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <nav className="sidebar-main-nav" aria-label="Разделы кабинета">
          {renderNav(MAIN_NAV)}
        </nav>
        <nav className="sidebar-bottom-nav" aria-label="Управление кабинетом">
          {renderNav(SERVICE_NAV)}
        </nav>
        <div className="sidebar-footer">
          <Link href={helpHref} className="workspace-help-link sidebar-help">
            <LifeBuoy size={18} aria-hidden="true" /> Поддержка
          </Link>
          © 2026 Навигатор продаж
        </div>
      </aside>
      <main ref={main} className="main" inert={!!activePanel}>
        <div className={backLink && /^\/promotion\/campaigns\/\d+\/\d+\/?$/.test(location) ? "app-topbar app-topbar-campaign" : "app-topbar"}>
          {backLink && <Link href={backLink} className="btn btn-outline app-back-link"><ArrowLeft size={16} aria-hidden="true" /> Назад</Link>}
          <div className="account-bar">
            {workspace && workspace.companies.length > 1 && <select aria-label="Активная компания" value={workspace.activeCompanyId} onChange={(event) => void changeCompany(event.target.value)}>
              {workspace.companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
            </select>}
            {pinnedRoute && <div className="header-actions">
              <span className="card-sub" role="status">{pinnedStore
                ? (pinnedStore.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + pinnedStore.storeName : 'Отчёт выбранного магазина'}</span>
              <Link className="btn btn-outline btn-sm" href={pinnedParent === '/inventory/ozon-placement' ? '/inventory?section=placement&store='
                : pinnedParent === '/' ? '/' : pinnedParent + '?store='}
                onClick={() => { localStorage.removeItem('navigator-active-store-id'); setActiveStoreId(''); }}>Все магазины</Link>
            </div>}
            {showGlobalStore && <select aria-label="Фильтр по магазину" value={displayedStoreId} onChange={event => {
              const id = event.target.value;
              if (id) localStorage.setItem('navigator-active-store-id', id);
              else localStorage.removeItem('navigator-active-store-id');
              setActiveStoreId(id);
              if (promotionStoreView && id) {
                navigate(promotionStoreView + '/' + id + promotionPeriod);
              } else if (storeInQuery) {
                const filters = new URLSearchParams(search);
                for (const key of ['order', 'posting', 'wbCard', 'ozonSku', 'article', 'sku', 'term']) filters.delete(key);
                filters.set('store', id);
                if (id && filters.get('platform') && filters.get('platform') !== 'all') {
                  filters.set('platform', stores.find(store => String(store.id) === id)?.marketplace ?? 'all');
                }
                navigate(location + '?' + filters + window.location.hash);
              }
            }}>
              <option value="">Все магазины</option>
              {stores.map(store => <option key={store.id} value={store.id}>{store.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {store.storeName}</option>)}
            </select>}
            <AccountMenu onLogout={onLogout} />
            {!mobile && <WorkspaceActivity />}
          </div>
        </div>
        <PageControls key={pageKey} hasDashboardToggle={location === '/' || /^\/dashboard\/\d+$/.test(location) ||
          location === '/sales' || location === '/promotion/funnel'} />
        {promotionStoreView && stores.length > 0 && <nav className="promotion-store-links" aria-label="Продвижение по магазинам">
          {stores.map(store => {
            const label = (store.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + store.storeName;
            return <div className="promotion-store-links-item" key={store.id}>
              <Link className="btn btn-outline" href={`/promotion/campaigns/${store.id}${promotionPeriod}`}>Кампании · {label}</Link>
              <Link className="btn btn-outline" href={`/promotion/actions/${store.id}${promotionPeriod}`}>Акции · {label}</Link>
            </div>;
          })}
        </nav>}
        {location === "/" && <ReceivedInvitations compact />}
        <Fragment key={showGlobalStore ? displayedStoreId : ''}><PageSpeedContext.Provider value={pageSpeed}>
          {children}
        </PageSpeedContext.Provider></Fragment>
      </main>
      <AiPanel mobileOpen={activePanel === 'assistant'} onClose={closePanel} />
    </div>
  );
}

function LegacyReportRedirect({ path }: { path: string }) {
  const query = useSearch();
  return <Redirect to={path + (query ? '?' + query : '') + window.location.hash} replace />;
}

export default function App({ onLogout }: { onLogout: () => void }) {
  useEffect(() => {
    const controller = new AbortController();
    const reportActivity = () => {
      if (document.visibilityState === 'visible') {
        void supportRequest<void>('/activity', { method: 'POST', signal: controller.signal }).catch(() => undefined);
      }
    };
    reportActivity();
    const timer = window.setInterval(reportActivity, 90_000);
    document.addEventListener('visibilitychange', reportActivity);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reportActivity);
    };
  }, []);

  return <ErrorBoundary><CollaborationProvider><InvitationProvider><AiProvider><Workspace onLogout={onLogout}>
    <Suspense fallback={<p role="status" className="card-sub">Открываем раздел…</p>}><Switch>
    <Route path="/"><DashboardPage /></Route>
    <Route path="/dashboard/:storeId">{({ storeId }) => <DashboardPage key={storeId} storeId={storeId} />}</Route>
    <Route path="/sales"><DashboardPage view="sales" /></Route>
    <Route path="/sales/products" component={SalesProductPage} />
    <Route path="/sales/abc-xyz" component={SalesAbcXyzPage} />
    <Route path="/sales/report/:name">{({ name }) => <SalesReportPage key={name} name={name} />}</Route>
    <Route path="/inbox"><Inbox /></Route>
    <Route path="/inbox/feedbacks"><Inbox tab="feedbacks" /></Route>
    <Route path="/inbox/wb-auto-replies"><Inbox replies /></Route>
    <Route path="/inbox/questions"><Inbox tab="questions" /></Route>
    <Route path="/inbox/chats"><Inbox tab="chats" /></Route>
    <Route path="/inbox/ozon-reviews"><Inbox ozon="reviews" /></Route>
    <Route path="/inbox/ozon-questions"><Inbox ozon="questions" /></Route>
    <Route path="/promotion"><Promotion /></Route>
    <Route path="/promotion/campaigns/:storeId/:campaignId">{({ storeId, campaignId }) => <Promotion key={storeId + ':' + campaignId} view="campaigns" storeId={storeId} campaignId={campaignId} />}</Route>
    <Route path="/promotion/campaigns/:storeId">{({ storeId }) => <Promotion key={storeId} view="campaigns" storeId={storeId} />}</Route>
    <Route path="/promotion/campaigns"><Promotion view="campaigns" /></Route>
    <Route path="/promotion/actions/:storeId/:actionId">{({ storeId, actionId }) => <Promotion key={storeId + ':' + actionId} view="actions" storeId={storeId} actionId={actionId} />}</Route>
    <Route path="/promotion/actions/:storeId">{({ storeId }) => <Promotion key={storeId} view="actions" storeId={storeId} />}</Route>
    <Route path="/promotion/actions"><Promotion view="actions" /></Route>
    <Route path="/promotion/search"><Promotion view="search" /></Route>
    <Route path="/promotion/funnel"><DashboardPage view="funnel" /></Route>
    <Route path="/marketplaces"><Redirect to="/settings" /></Route>
    <Route path="/marketplace/:id"><Redirect to="/settings" /></Route>
    <Route path="/products"><StoreCatalog key="overview" view="overview" /></Route>
    <Route path="/products/catalog"><StoreCatalog key="catalog" /></Route>
    <Route path="/products/barcodes" component={ProductBarcodes} />
    <Route path="/products/photo-tests" component={WbPhotoTests} />
    <Route path="/inventory" component={Inventory} />
    <Route path="/inventory/supply/:id">{({ id }) => <InventorySupply key={id} id={id} />}</Route>
    <Route path="/finance" component={Finance} />
    <Route path="/quality" component={Quality} />
    <Route path="/events" component={StoreEvents} />
    <Route path="/settings/integrations" component={IntegrationStatus} />
    <Route path="/finance/unit" component={UnitPage} />
    <Route path="/unit"><LegacyReportRedirect path="/finance/unit" /></Route>
    <Route path="/inventory/ozon-placement/:storeId">{({ storeId }) => <OzonPlacement key={storeId} storeId={storeId} />}</Route>
    <Route path="/products/prices/:storeId/:sellerSku">{({ storeId, sellerSku }) => <StoreCatalog view="history" storeId={storeId} sellerSku={sellerSku} />}</Route>
    <Route path="/products/prices"><StoreCatalog view="prices" /></Route>
    <Route path="/products/archive"><StoreCatalog view="archive" /></Route>
    <Route path="/products/documents/brands"><ProductDocuments brands /></Route>
    <Route path="/products/documents"><ProductDocuments /></Route>
    <Route path="/products/minimum/:storeId/:sellerSku">{({ storeId, sellerSku }) => <StoreCatalog view="minimum" storeId={storeId} sellerSku={sellerSku} />}</Route>
    <Route path="/products/minimum"><StoreCatalog view="minimum" /></Route>
    <Route path="/costs"><LegacyReportRedirect path="/products/minimum" /></Route>
    <Route path="/products/new"><ProductsPage newProduct /></Route>
    <Route path="/products/card/:productId">{({ productId }) => <ProductsPage key={productId} productId={productId} />}</Route>
    <Route path="/settings" component={SettingsPage} />
    <Route path="/team" component={TeamPage} />
    <Route path="/tasks" component={TasksPage} />
    <Route path="/support" component={SupportPage} />
    <Route path="/support/users" component={SupportRegistry} />
    <Route path="/support/users/health" component={SupportHealth} />
    <Route path="/support/users/:userId">{({ userId }) => <SupportUserPage key={userId} userId={userId} />}</Route>
    <Route path="/chats" component={ChatsPage} />
    <Route path="/invitations/accept" component={TeamPage} />
    <Route path="/invitations"><ReceivedInvitations /></Route>
    <Route component={NotFoundPage} />
  </Switch><ReportPageSpeed /></Suspense></Workspace></AiProvider></InvitationProvider></CollaborationProvider></ErrorBoundary>;
}
