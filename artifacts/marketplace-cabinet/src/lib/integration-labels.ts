export const datasetName: Record<string, string> = { snapshot: 'Дашборд', finance: 'Финансы', 'finance-balance': 'Балансы и выплаты',
  catalog: 'Каталог', orders: 'Заказы', promotion: 'Продвижение', 'catalog-prices': 'Цены', attention: 'Требует внимания',
  inventory: 'Запасы и поставки', quality: 'Качество и штрафы', notices: 'Новости и уведомления', 'wb-order-feed': 'Лента заказов ВБ',
  'wb-inbox': 'Отзывы и вопросы ВБ', 'wb-chat-events': 'Чаты ВБ', 'wb-funnel-day': 'Воронка ВБ за день', 'wb-funnel-week': 'Воронка ВБ за неделю',
  'search-terms': 'Поисковые запросы', 'campaign-details': 'Настройки кампании', 'action-products': 'Товары акции',
  placement: 'Стоимость размещения FBO', 'buyer-price': 'Цены на витрине Ozon', subscription: 'Тариф Ozon', 'wb-finance-documents': 'Финансовые документы ВБ',
  'ozon-ad-phrases': 'Поисковые фразы рекламы Ozon', 'ozon-paid-orders': 'Заказы с оплатой за заказ Ozon', 'wb-cluster-settings': 'Ставки и минус-фразы ВБ',
  'supply-detail': 'Карточка поставки', 'product-publication': 'Проверка публикации товара', documents: 'Документы товаров Ozon',
  'ozon-seller-actions': 'Акции продавца Ozon', buyouts: 'Выкупы Ozon', 'ozon-inbox-access': 'Отзывы и вопросы Ozon' };

export const sourceName: Record<string, string> = {
  'platform-stock': 'Остатки на складах площадки', 'seller-stock': 'Остатки на складах продавца',
  'wb-stock-summary': 'Остатки на складах ВБ и выкупы', 'wb-seller-stock-summary': 'Сводные остатки по складам продавца ВБ',
  'ozon-campaign-stock': 'Остатки Ozon FBO для кампаний',
  'ozon-pvz-returns': 'Возвраты Ozon к получению', 'wb-pvz-returns': 'Возвраты ВБ к получению',
  'wb-warehouse-remains': 'Резервный складской отчёт ВБ',
  'ozon-sellable-stock': 'Остатки товаров Ozon в продаже',
  supplies: 'Поставки', warehouses: 'Склады', 'removal-stock': 'Вывоз со склада Ozon', 'removal-supply': 'Вывоз с поставки Ozon',
  reviews: 'Доступ к отзывам Ozon', questions: 'Доступ к вопросам Ozon',
  billing: 'Рекламный баланс', 'daily-limit': 'Дневной лимит рекламы', products: 'Товары кампании', objects: 'Объекты кампании',
};

const problems: Record<string, string> = {
  subscription: 'Ограничение тарифа', permission: 'Не хватает доступа к источнику',
  credential: 'Площадка отклонила ключ', 'rate-limit': 'Ждём разрешённый интервал',
  transport: 'Площадка не отвечает', 'response-shape': 'Неожиданный формат ответа площадки',
  provider: 'Ошибка источника',
};

export function integrationProblemLabel(problem: string | null | undefined) {
  return problem ? problems[problem] ?? 'Требуется проверка' : null;
}
