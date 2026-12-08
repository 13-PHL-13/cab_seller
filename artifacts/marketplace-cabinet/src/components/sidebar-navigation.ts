import { useEffect, useState, type RefObject } from 'react';
import {
  Activity, Archive, BarChart3, Ban, Bell, Boxes, Building2, Cable, Calculator, ChartLine,
  CircleAlert, CircleHelp, ClipboardList, FileText, Filter, Layers, ListChecks, MapPin, Megaphone,
  MessagesSquare, Package, PackageMinus, ReceiptText, Repeat2, Ruler, Search, ShoppingCart,
  Star, Store, Tag, TicketPercent, Truck, UsersRound, Wallet, Warehouse, type LucideIcon,
} from 'lucide-react';

export type Subsection = readonly [href: string, title: string, icon: LucideIcon];
export const SUB_NAV: Record<string, readonly Subsection[]> = {
  '/': [
    ['#sales-attention', 'Требует внимания', CircleAlert],
    ['#orders-chart', 'Заказы', ShoppingCart], ['#orders-breakdown', 'Заказы по площадкам', Layers],
    ['#bought-chart', 'Выкупы ВБ', Package], ['#funnel-chart', 'Воронка ВБ', Filter],
    ['#finance-summary', 'Сводка по финансам', Wallet], ['#stores-section', 'По магазинам', Store],
  ],
  '/sales': [
    ['#orders-chart', 'Динамика заказов', ChartLine], ['#orders-breakdown', 'Заказы по магазинам', Store],
    ['#bought-chart', 'Выкупы ВБ', Package],
    ['#all-orders', 'Все заказы', ClipboardList], ['#sales-abc-xyz', 'ABC/XYZ-анализ', BarChart3],
    ['#sales-top-products', 'Самые продаваемые товары', Star], ['#sales-products', 'Продажи по товарам', Package],
    ['#returns', 'Отмены и возвраты', Repeat2],
    ['#sales-geography', 'География продаж', MapPin], ['#sales-delivery', 'Доставка и самовывоз', Truck],
    ['#sales-seasonality', 'Сезонность по заказам', ChartLine],
  ],
  '/promotion': [
    ['/promotion/campaigns', 'Продвижение', Megaphone], ['/promotion/actions', 'Акции', TicketPercent],
    ['/promotion/search', 'Поисковые запросы', Search],
  ],
  '/inbox': [
    ['/inbox/feedbacks', 'Отзывы ВБ', Star], ['/inbox/questions', 'Вопросы ВБ', CircleHelp],
    ['/inbox/chats', 'Чаты ВБ', MessagesSquare], ['/inbox/wb-auto-replies', 'Автоответы ВБ на 5 звёзд', Star],
    ['/inbox/ozon-reviews', 'Отзывы Ozon', Star], ['/inbox/ozon-questions', 'Вопросы Ozon', CircleHelp],
  ],
  '/products': [
    ['/products/photo-tests', 'A/B-тест главного фото', ChartLine],
    ['/products/catalog', 'Каталог', Package],
    ['/products/barcodes', 'Штрихкоды товаров', Tag],
    ['/products/prices', 'Цены', Tag], ['/products/minimum', 'Себестоимость и минимальные цены', Calculator],
    ['/products/archive', 'Архив и корзина', Archive],
    ['/products/documents', 'Документы', FileText], ['/products/documents/brands', 'Права на бренд', FileText],
  ],
  '/inventory': [
    ['/inventory?section=overview', 'Обзор', Boxes], ['/inventory?section=stock', 'Остатки', Package],
    ['/inventory?section=supplies', 'Поставки', Truck], ['/inventory?section=warehouses', 'Склады и фулфилмент', Warehouse],
    ['/inventory?section=rates', 'Тарифы логистики', ReceiptText],
    ['/inventory?section=placement', 'Стоимость размещения Ozon', ReceiptText],
    ['/inventory?section=pickup-returns', 'Возвраты к получению', Repeat2],
    ['/inventory?section=removal', 'Вывоз и списания', PackageMinus],
  ],
  '/finance': [
    ['/finance?section=overview', 'Обзор и прибыль', ChartLine], ['/finance?section=accruals', 'Начисления и удержания', ReceiptText],
    ['/finance?section=balance', 'Баланс, выплаты и сверка', Wallet], ['/finance?section=cost', 'Себестоимость и собственные расходы', Tag],
    ['/finance?section=unit', 'Юнит-экономика и минимальная цена', Calculator], ['/finance?section=documents', 'Документы и отчёты', FileText],
  ],
  '/quality': [
    ['/quality?source=rating', 'Рейтинги Ozon', Star], ['/quality?source=history', 'История рейтингов Ozon', Activity],
    ['/quality?source=index', 'Индекс ошибок Ozon', Activity], ['/quality?source=postings', 'Отправления с ошибками', Truck],
    ['/quality?source=measurements', 'Замеры ВБ', Ruler], ['/quality?source=penalties', 'Надбавки ВБ', ReceiptText],
    ['/quality?source=blocked', 'Блокировки ВБ', Ban],
  ],
  '/events': [
    ['/events?tab=notices', 'Важное от площадок', Bell], ['/events?tab=orders', 'Статусы заказов', ListChecks],
  ],
  '/marketplaces': [['/marketplace/ozon', 'Ozon', Store], ['/marketplace/wb', 'Wildberries', Store]],
  '/settings': [
    ['/settings?section=api', 'API-подключения', Cable], ['/settings?section=ai', 'ИИ-помощник', MessagesSquare],
    ['/settings?section=profile', 'Профиль', UsersRound], ['/settings?section=notifications', 'Уведомления', Bell],
    ['/settings/integrations', 'Состояние интеграций', Activity],
  ],
  '/team': [['/team?section=companies', 'Мои компании', Building2], ['/team?section=access', 'Мой доступ', CircleHelp],
    ['/team?section=members', 'Участники', UsersRound], ['/team?section=invitations', 'Приглашения', UsersRound]],
  '/tasks': [['/tasks?view=active', 'Активные', ListChecks], ['/tasks?view=archive', 'Архив', Archive]],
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
    : location.startsWith('/sales/report/') ? ({
      returns: '#returns', geography: '#sales-geography', delivery: '#sales-delivery', orders: '#all-orders',
    } as Record<string, string>)[location.split('/').at(-1) ?? '']
    : location.startsWith('/inventory/supply/') ? '/inventory?section=supplies'
    : location.startsWith('/inventory/ozon-placement/') ? '/inventory?section=placement'
    : location === '/finance/unit' ? '/finance?section=unit'
    : location === '/invitations/accept' ? '/team?section=members'
    : undefined;
  if (items.some(([href]) => href === detailSection)) return detailSection;
  return explicit?.href ?? routes.filter(({ query }) => !query).sort((a, b) => b.path.length - a.path.length)[0]?.href;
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
      const internalScroll = getComputedStyle(root).overflowY === 'auto';
      const page = internalScroll ? root : document.scrollingElement;
      const padding = Number.parseFloat(getComputedStyle(internalScroll ? root : document.documentElement).scrollPaddingTop) || 0;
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
    root.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('resize', schedule);
    update();
    return () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      root.removeEventListener('scroll', schedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('resize', schedule);
    };
  }, [items, location, search, route, main]);
  return route ?? (items.some(([href]) => href === anchor) ? anchor : undefined);
}
