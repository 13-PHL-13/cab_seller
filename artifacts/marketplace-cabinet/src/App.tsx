import { useEffect, useState } from 'react';
import { Link, Route, Switch, useLocation } from 'wouter';
import CollaborationProvider, { useCollaboration } from '@/components/CollaborationProvider';
import ChatsPage, { AiProvider, AiPanel } from '@/components/AiWorkspace';
import { BarChart3, LayoutGrid, Menu, Settings, Store, Wallet, Package, UsersRound, ListTodo, Sparkles, Megaphone, MessagesSquare, Boxes } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { BrandLogo } from '@/components/Logo';
import DashboardPage from '@/pages/Dashboard';
import MarketplacesPage from '@/pages/Marketplaces';
import MarketplaceDetailPage from '@/pages/MarketplaceDetail';
import ProductsPage from '@/pages/Products';
import Promotion from '@/pages/Promotion';
import StoreCatalog from '@/pages/StoreCatalog';
import OzonPlacement from '@/pages/OzonPlacement';
import { SalesProductPage } from '@/pages/SalesDetails';
import ProductDocuments from '@/pages/ProductDocuments';
import SettingsPage from '@/pages/Settings';
import NotFoundPage from '@/pages/NotFound';
import TeamPage from '@/pages/Team';
import TasksPage from '@/pages/Tasks';
import { getWorkspace, switchCompany } from '@/lib/workspace-api';
import { getMarketplaceStores } from '@/lib/marketplace-api';
import type { Workspace } from '@/lib/workspace-api';
import { ErrorBoundary } from '@/components/error-boundary';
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
  { label: 'Отзывы и чаты', icon: MessagesSquare },
  { href: '/products', label: 'Товары', icon: Package, sections: ['products'] },
  { label: 'Запасы и поставки', icon: Boxes },
  { label: 'Финансы', icon: Wallet, sections: ['finance'] },
];

const SERVICE_NAV: NavItem[] = [
  { href: '/settings', label: 'Подключения API', icon: Settings, sections: ['settings'] },
  { href: '/team', label: 'Компания и команда', icon: UsersRound },
  { href: '/tasks', label: 'Поручения', icon: ListTodo, sections: ['tasks'] },
  { href: '/chats', label: 'Чаты с ИИ', icon: Sparkles, sections: ['dashboard'] },
  { href: '/marketplaces', label: 'Маркетплейсы', icon: Store, sections: ['marketplaces'], aliases: ['/marketplace'] },
];

function Workspace({ children, userEmail, onLogout }: { children: React.ReactNode; userEmail: string; onLogout: () => void }) {
  const collaboration = useCollaboration();
  const receivedCount = collaboration.tasks.filter(task => task.assigneeUserId === collaboration.workspace?.currentUserId && !['completed','archived'].includes(task.status)).length;
  const [location] = useLocation();
  const [open, setOpen] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [stores, setStores] = useState<Array<{ id: number; marketplace: string; storeName: string }>>([]);
  const [activeStoreId, setActiveStoreId] = useState(() => localStorage.getItem('navigator-active-store-id') ?? '');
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
      return <Link key={href} href={href} className={`nav-item${active ? ' active' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => setOpen(false)}>{content}</Link>;
    });
  return (
    <div className="app">
      <aside className={`sidebar${open ? ' open' : ''}`}>
        <div className="brand brand-approved"><BrandLogo dark /></div>
        <nav className="sidebar-main-nav" aria-label="Разделы кабинета">
          {renderNav(MAIN_NAV)}
        </nav>
        <nav className="sidebar-bottom-nav" aria-label="Управление кабинетом">
          {renderNav(SERVICE_NAV)}
        </nav>
        <div className="sidebar-footer">© 2026 Навигатор продаж</div>
      </aside>
      <main className="main">
        <div className="app-topbar">
          <button className="mobile-menu-btn" aria-label="Меню" onClick={() => setOpen((v) => !v)}><Menu size={18} /></button>
          <div className="account-bar">{workspace && workspace.companies.length > 1 && <select aria-label="Активная компания" value={workspace.activeCompanyId} onChange={(event) => void changeCompany(event.target.value)}>{workspace.companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</select>}{stores.length > 0 && location !== '/' && !location.startsWith('/dashboard/') && location !== '/sales' && location !== '/promotion/funnel' && <select aria-label="Фильтр по магазину" value={activeStoreId} onChange={(event) => { const id = event.target.value; if (id) localStorage.setItem('navigator-active-store-id', id); else localStorage.removeItem('navigator-active-store-id'); setActiveStoreId(id); window.location.reload(); }}><option value="">Все магазины</option>{stores.map((store) => <option key={store.id} value={store.id}>{store.storeName} · {store.marketplace === 'ozon' ? 'Ozon' : 'Wildberries'}</option>)}</select>}<span title={userEmail}>{userEmail}</span><button className="btn" onClick={onLogout}>Выйти</button></div>
        </div>
        {children}
      </main>
      <AiPanel />
    </div>
  );
}

export default function App({ userEmail, onLogout }: { userEmail: string; onLogout: () => void }) {
  return <ErrorBoundary><CollaborationProvider><AiProvider><Workspace userEmail={userEmail} onLogout={onLogout}><Switch>
    <Route path="/"><DashboardPage /></Route>
    <Route path="/dashboard/:storeId">{({ storeId }) => <DashboardPage key={storeId} storeId={storeId} />}</Route>
    <Route path="/sales"><DashboardPage view="sales" /></Route>
    <Route path="/sales/products" component={SalesProductPage} />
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
    <Route path="/chats" component={ChatsPage} />
    <Route path="/invitations/accept" component={TeamPage} />
    <Route component={NotFoundPage} />
  </Switch></Workspace></AiProvider></CollaborationProvider></ErrorBoundary>;
}
