import { useEffect, useState, type RefObject } from 'react';
import {
  Activity, Archive, BarChart3, Ban, Bell, Boxes, Building2, Cable, Calculator, ChartLine,
  CircleHelp, ClipboardList, FileText, Filter, Layers, ListChecks, MapPin, Megaphone,
  MessagesSquare, Package, PackageMinus, ReceiptText, Repeat2, Ruler, Search, ShoppingCart,
  Star, Store, Tag, TicketPercent, Truck, UsersRound, Wallet, Warehouse, type LucideIcon,
} from 'lucide-react';

export type Subsection = readonly [href: string, title: string, icon: LucideIcon];
export const SUB_NAV: Record<string, readonly Subsection[]> = {
  '/': [
    ['#orders-chart', 'Заказы', ShoppingCart], ['#orders-breakdown', 'Заказы по площадкам', Layers],
    ['#finance-summary', 'Сводка по финансам', Wallet], ['#stores-section', 'По магазинам', Store],
  ],
  '/sales': [
    ['#orders-chart', 'Динамика заказов', ChartLine], ['#orders-breakdown', 'Заказы по магазинам', Store],
    ['#sales-top-products', 'Самые продаваемые товары', Star], ['#sales-products', 'Продажи по товарам', Package],
    ['#returns', 'Отмены и возвраты', Repeat2], ['#sales-abc-xyz', 'ABC/XYZ-анализ', BarChart3],
    ['#sales-geography', 'География продаж', MapPin], ['#sales-delivery', 'Доставка и самовывоз', Truck],
    ['#all-orders', 'Все заказы', ClipboardList],
  ],
  '/promotion': [
    ['/promotion/campaigns', 'Продвижение', Megaphone], ['/promotion/actions', 'Акции', TicketPercent],
    ['/promotion/search', 'Поисковые запросы', Search], ['/promotion/funnel', 'Воронка ВБ', Filter],
  ],
  '/inbox': [
    ['/inbox/feedbacks', 'Отзывы ВБ', Star], ['/inbox/questions', 'Вопросы ВБ', CircleHelp],
    ['/inbox/chats', 'Чаты ВБ', MessagesSquare],
    ['/inbox/ozon-reviews', 'Отзывы Ozon', Star], ['/inbox/ozon-questions', 'Вопросы Ozon', CircleHelp],
  ],
  '/products': [
    ['/products/prices', 'Цены', Tag], ['/products/archive', 'Архив и корзина', Archive],
    ['/products/documents', 'Документы', FileText], ['/products/minimum', 'Минимальные цены', Calculator],
  ],
  '/inventory': [
    ['#inventory-overview', 'Обзор', Boxes], ['#inventory-stock', 'Остатки', Package],
    ['#inventory-supplies', 'Поставки', Truck], ['#inventory-warehouses', 'Склады и фулфилмент', Warehouse],
    ['#inventory-rates', 'Тарифы логистики', ReceiptText], ['#inventory-removal', 'Вывоз и списания', PackageMinus],
  ],
  '/finance': [
    ['#finance-overview', 'Обзор и прибыль', ChartLine], ['#finance-accruals', 'Начисления и удержания', ReceiptText],
    ['#finance-balance', 'Баланс, выплаты и сверка', Wallet], ['#finance-cost', 'Себестоимость и собственные расходы', Tag],
    ['#finance-unit', 'Юнит-экономика и минимальная цена', Calculator], ['#finance-documents', 'Документы и отчёты', FileText],
  ],
  '/quality': [
    ['/quality?source=rating', 'Рейтинги Ozon', Star], ['/quality?source=index', 'Индекс ошибок Ozon', Activity],
    ['/quality?source=measurements', 'Замеры ВБ', Ruler], ['/quality?source=penalties', 'Надбавки ВБ', ReceiptText],
    ['/quality?source=blocked', 'Блокировки ВБ', Ban],
  ],
  '/events': [
    ['/events?tab=notices', 'Важное от площадок', Bell], ['/events?tab=orders', 'Статусы заказов', ListChecks],
  ],
  '/settings': [['/settings/integrations', 'Состояние интеграций', Cable]],
  '/team': [['#team-companies', 'Мои компании', Building2], ['#team-members', 'Участники', UsersRound]],
  '/tasks': [['/tasks', 'Активные', ListChecks], ['/tasks?view=archive', 'Архив', Archive]],
};

export const EMPTY_SUB_NAV: readonly Subsection[] = [];

export function isSidebarPath(location: string, path: string): boolean {
  return location === path || (path !== '/' && location.startsWith(path + '/'));
}

function activeRoute(items: readonly Subsection[], location: string, search: string): string | undefined {
  const params = new URLSearchParams(search);
  const routes = items.filter(([href]) => !href.startsWith('#')).map(([href]) => {
    const [path, query] = href.split('?');
    return { href, path, query };
  }).filter(({ path }) => isSidebarPath(location, path));
  const explicit = routes.find(({ query }) => query &&
    [...new URLSearchParams(query)].every(([key, value]) => params.get(key) === value));
  const detailSection = location === '/sales/products' ? '#sales-products'
    : location === '/sales/abc-xyz' ? '#sales-abc-xyz'
    : location.startsWith('/inventory/supply/') ? '#inventory-supplies'
    : location.startsWith('/inventory/ozon-placement/') ? '#inventory-rates'
    : location === '/finance/unit' ? '#finance-unit'
    : location === '/invitations/accept' ? '#team-members'
    : undefined;
  if (items.some(([href]) => href === detailSection)) return detailSection;
  return explicit?.href ?? routes.find(({ query }) => !query)?.href ?? routes[0]?.href;
}

export function useCurrentSubsection(
  items: readonly Subsection[], location: string, search: string, main: RefObject<HTMLElement | null>,
): string | undefined {
  const [anchor, setAnchor] = useState<string>();
  const route = activeRoute(items, location, search);
  useEffect(() => {
    if (route || !main.current || !items.some(([href]) => href.startsWith('#'))) {
      setAnchor(undefined);
      return;
    }
    const root = main.current;
    let frame = 0;
    let requestedHash = window.location.hash;
    let reachedHash = false;
    const update = () => {
      frame = 0;
      const page = document.scrollingElement;
      const padding = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      const nearEnd = Boolean(page && page.scrollTop > 0 && page.scrollHeight - page.scrollTop - page.clientHeight < 8);
      const blocks = items.flatMap(([href]) => {
        if (!href.startsWith('#')) return [];
        const node = document.getElementById(href.slice(1));
        return node && root.contains(node) && node.getClientRects().length ? [{ href, node, top: node.getBoundingClientRect().top }] : [];
      }).sort((a, b) => a.top - b.top);
      const activationLine = (node: HTMLElement) => padding + (Number.parseFloat(getComputedStyle(node).scrollMarginTop) || 0);
      const requested = blocks.find(block => block.href === requestedHash);
      if (page && requested) {
        const expected = Math.min(page.scrollHeight - page.clientHeight,
          Math.max(0, page.scrollTop + requested.top - activationLine(requested.node)));
        if (Math.abs(page.scrollTop - expected) < 10) {
          reachedHash = true;
          setAnchor(requested.href);
          return;
        }
        if (reachedHash) requestedHash = '';
      }
      const current = nearEnd ? blocks.at(-1) : blocks.findLast(({ node, top }) =>
        top <= activationLine(node) + 12);
      setAnchor(current?.href);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const onHashChange = () => {
      requestedHash = window.location.hash;
      reachedHash = false;
      schedule();
    };
    const size = new ResizeObserver(schedule);
    size.observe(root);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('resize', schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('resize', schedule);
    };
  }, [items, location, search, route, main]);
  return route ?? (items.some(([href]) => href === anchor) ? anchor : undefined);
}
