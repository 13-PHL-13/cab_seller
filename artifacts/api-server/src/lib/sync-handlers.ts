import { decryptCredentials } from './marketplace-credentials';
import { getOzonSnapshot, getWildberriesFunnelDay, getWildberriesFunnelWeek, getWildberriesSnapshot, loadWbCampaignFunnel } from './marketplace-data';
import { getOzonFinanceReport } from './marketplace-finance-ozon';
import { getWildberriesFinanceReport } from './marketplace-finance';
import { loadOzonCatalogPrices, loadOzonPhotoCategories, loadProductsForImport, loadWbCatalogPrices } from './marketplace-catalog';
import { reserveMarketplaceRequest, sharedDataset,type startMarketplaceSync } from './marketplace-sync';
import {getOzonSubscription,loadOzonInboxCounter,type OzonSubscription} from './ozon-subscription';
import { isOzonInboxFeature, loadOzonInboxEntries } from './ozon-inbox';
import {SyncRejected} from './sync-context';
import { getOzonBuyouts } from './ozon-buyouts';
import { loadMarketplaceOrders, loadWbOrderFeed } from './marketplace-orders';
import { loadActionProducts, loadCampaignDetails, loadMarketing, loadOzonSearchTerms, loadWbAdvertisingBalance, loadWbCampaignBid, loadWbDailyLimit, loadWbSearchTerms, loadWbClusterSettings } from './marketplace-promotion';
import { loadAttention } from './marketplace-attention';
import { isInboxTab, loadInbox, loadChatEvents } from './marketplace-inbox';
import { loadInventory, loadSupplyDetail } from './marketplace-inventory';
import { loadQuality, qualitySources } from './marketplace-quality';
import { loadMarketplaceNotices } from './marketplace-notices';
import { loadWbFinanceDocuments } from './wb-finance-documents';
import { loadOzonSellerActions, loadOzonSellerActionProducts } from './ozon-seller-actions';
import { fetchFinanceBalance } from './finance-overview';
import { loadOzonProductDocuments } from './marketplace-documents';
import { loadOzonGeneratedReport } from './ozon-generated-reports';
import { loadOzonAdvertisingPhrases, loadOzonPaidOrders } from './ozon-ad-phrases';
import { loadOzonPublication, loadWbPublicationErrors } from './product-publication-status';

const ozonReport = (kind: 'placement' | 'buyer-price') =>
  (connection: Parameters<typeof loadOzonGeneratedReport>[0], params: { from?: string; to?: string }) => {
    if (connection.marketplace !== 'ozon' || !params.from || !params.to) throw new Error('Ozon: не задан период отчёта.');
    return loadOzonGeneratedReport(connection, kind, params.from, params.to);
  };

export const syncHandlers: Parameters<typeof startMarketplaceSync>[0] = {
  'ozon-photo-categories': connection => {
    if (connection.marketplace !== 'ozon') throw new Error('Выберите магазин Ozon для проверки категорий.');
    return loadOzonPhotoCategories(decryptCredentials(connection.credentialsCiphertext));
  },
  'product-publication': (connection, { taskId }) => {
    const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
    if (connection.marketplace === 'wildberries') return loadWbPublicationErrors(credentials);
    if (connection.marketplace === 'ozon' && taskId && /^[1-9]\d*$/.test(taskId) && Number.isSafeInteger(Number(taskId))) {
      return loadOzonPublication(credentials, taskId);
    }
    throw new Error('Не задан номер задания Ozon.');
  },
  'ozon-inbox-access': (connection, { inboxTab }) => {
    if (connection.marketplace !== 'ozon' || (inboxTab !== 'reviews' && inboxTab !== 'questions')) throw new Error('Ozon: проверка не найдена.');
    return loadOzonInboxCounter(decryptCredentials(connection.credentialsCiphertext), inboxTab);
  },
  'ozon-inbox-entries': (connection, { inboxTab, inboxCursor, reviewStatus, reviewFrom, reviewId, oldest }) => {
    if (connection.marketplace !== 'ozon' || !isOzonInboxFeature(inboxTab)) throw new Error('Ozon: выберите отзывы или вопросы.');
    return loadOzonInboxEntries(decryptCredentials(connection.credentialsCiphertext), inboxTab, inboxCursor,
      { status: reviewStatus, publishedFrom: reviewFrom, id: reviewId, oldest });
  },
  'wb-funnel-day': (connection, params) => {
    if (connection.marketplace !== 'wildberries' || !params.from || params.from !== params.to) throw new Error('ВБ: не задан день воронки.');
    return getWildberriesFunnelDay(decryptCredentials(connection.credentialsCiphertext), params.from);
  },
  'wb-funnel-week': (connection, params) => {
    if (connection.marketplace !== 'wildberries' || !params.from || !params.to) throw new Error('ВБ: не задана неделя воронки.');
    return getWildberriesFunnelWeek(decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
  },
  'wb-campaign-funnel': (connection, { from, to, sku }) => {
    const ids = sku?.split(',').map(Number) ?? [];
    if (connection.marketplace !== 'wildberries' || !from || !to || !ids.length || ids.length > 20 ||
        ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('ВБ: выберите до 20 карточек для дневной статистики.');
    return loadWbCampaignFunnel(decryptCredentials(connection.credentialsCiphertext), from, to, ids);
  },
  'wb-cluster-settings': (connection, { campaignId, sku }) => {
    if (connection.marketplace !== 'wildberries' || !campaignId || !sku) throw new Error('ВБ: выберите кампанию и товар.');
    return loadWbClusterSettings(decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext).apiKey, campaignId, sku);
  },
  'wb-order-feed': (connection, params) => {
    if (connection.marketplace !== 'wildberries' || !params.from || !params.to) throw new Error('ВБ: не задан период ленты заказов.');
    return loadWbOrderFeed(decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
  },
  placement: ozonReport('placement'),
  'buyer-price': ozonReport('buyer-price'),
  documents: (connection) => {
    if (connection.marketplace !== 'ozon') throw new Error('Этот источник документов поддерживает Ozon.');
    return loadOzonProductDocuments(decryptCredentials(connection.credentialsCiphertext));
  },
  attention: (connection) => {
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Неизвестная площадка.');
    return loadAttention(connection.marketplace, decryptCredentials(connection.credentialsCiphertext));
  },
  'wb-inbox': (connection, { inboxTab, answered, page, oldest }) => {
    if (connection.marketplace !== 'wildberries' || !isInboxTab(inboxTab)) throw new Error('Вкладка обращений ВБ недоступна.');
    return loadInbox(decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext).apiKey, inboxTab, Boolean(answered), page ?? 0, oldest);
  },
  'wb-chat-events': (connection, { cursor }) => {
    if (connection.marketplace !== 'wildberries') throw new Error('История чатов ВБ недоступна.');
    return loadChatEvents(decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext).apiKey, cursor ?? 0);
  },
  inventory: (connection, { inventorySource, from = '', to = '' }) => {
    if (!inventorySource || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Складской отчёт недоступен.');
    return loadInventory(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), inventorySource, from, to);
  },
  'supply-detail': (connection, { supplyId, preorder, supplySource }) => {
    if (!supplyId || !supplySource || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) {
      throw new Error('Выберите поставку и отчёт.');
    }
    return loadSupplyDetail(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), supplyId, Boolean(preorder), supplySource);
  },
  quality: (connection, { qualitySource, from, to }) => {
    if (!qualitySource || connection.marketplace !== qualitySources[qualitySource].marketplace) throw new Error('Отчёт недоступен для этой площадки.');
    return loadQuality(decryptCredentials(connection.credentialsCiphertext), qualitySource, from, to);
  },
  notices: (connection, { from }) => {
    if (!from || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Источник сообщений недоступен.');
    return loadMarketplaceNotices(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), from);
  },
  'wb-finance-documents': (connection, { from, to }) => {
    if (connection.marketplace !== 'wildberries' || !from || !to) throw new Error('Документы ВБ недоступны.');
    return loadWbFinanceDocuments(decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext).apiKey, from, to);
  },
  'finance-balance': (connection, { from, to }) => {
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Площадка недоступна.');
    return fetchFinanceBalance(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), from && to ? { from, to } : undefined);
  },
  'catalog-prices': async (connection, { sourceVersion }) => {
    if (connection.marketplace === 'wildberries') return { rows: await loadWbCatalogPrices(decryptCredentials(connection.credentialsCiphertext), sourceVersion === 2) };
    if (connection.marketplace !== 'ozon') throw new Error('Неизвестная площадка.');
    return { rows: await loadOzonCatalogPrices(decryptCredentials(connection.credentialsCiphertext)) };
  },
  'action-products': (connection, params) => {
    if (!params.actionId || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Не выбрана акция.');
    return loadActionProducts(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.actionId, params.candidates === false);
  },
  promotion: (connection, params) => {
    if (!params.from || !params.to) throw new Error('Не задан период продвижения.');
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Неизвестная площадка.');
    return loadMarketing(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
  },
  'ozon-seller-actions': (connection, { actionId, candidates, cursor, page }) => {
    if (connection.marketplace !== 'ozon') throw new Error('Собственные акции доступны для Ozon.');
    const keys = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
    return actionId ? loadOzonSellerActionProducts(keys, actionId, Boolean(candidates), cursor) : loadOzonSellerActions(keys, page);
  },
  'campaign-details': (connection, params) => {
    const credentials = decryptCredentials<Parameters<typeof loadCampaignDetails>[1]>(connection.credentialsCiphertext);
    if (connection.marketplace === 'wildberries' && params.campaignMode === 'billing') return loadWbAdvertisingBalance(credentials);
    if (!params.campaignId || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Не выбрана кампания.');
    if (connection.marketplace === 'wildberries' && params.campaignMode === 'daily-limit') return loadWbDailyLimit(credentials, params.campaignId);
    if (connection.marketplace === 'wildberries' && params.campaignMode === 'bid-recommendation' && params.sku) {
      return loadWbCampaignBid(credentials, params.campaignId, params.sku);
    }
    return loadCampaignDetails(connection.marketplace, credentials, params.campaignId, params.campaignMode, params.strategy);
  },
  'search-terms': (connection, { from, to, sku }) => {
    if (!from || !to) throw new Error('Не задан период поисковых запросов.');
    const credentials = decryptCredentials(connection.credentialsCiphertext) as Parameters<typeof loadOzonSearchTerms>[0];
    if (connection.marketplace === 'wildberries') return loadWbSearchTerms(credentials.apiKey, from, to);
    if (connection.marketplace === 'ozon' && sku) return loadOzonSearchTerms(credentials, sku, from, to);
    throw new Error('Не выбран товар для отчёта Ozon.');
  },
  'ozon-ad-phrases': (connection, { from, to, campaignId }) => {
    if (connection.marketplace !== 'ozon' || !from || !to || !campaignId) throw new Error('Выберите кампанию Ozon с показами в поиске.');
    return loadOzonAdvertisingPhrases(connection, campaignId, from, to, url => reserveMarketplaceRequest(connection, url));
  },
  'ozon-paid-orders': (connection, { from, to }) => {
    if (connection.marketplace !== 'ozon' || !from || !to) throw new Error('Ozon: не задан период рекламного отчёта.');
    return loadOzonPaidOrders(connection, from, to, url => reserveMarketplaceRequest(connection, url));
  },
  orders: (connection, params) => {
    if (!params.from || !params.to) throw new Error('Не задан период заказов.');
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Неизвестная площадка.');
    return loadMarketplaceOrders(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.from, params.to,
      connection.marketplace === 'ozon' && params.sourceVersion === 3,
      connection.marketplace === 'ozon' && params.sourceVersion === 4, params.calendar === 'moscow');
  },
  subscription:(connection)=>getOzonSubscription(decryptCredentials(connection.credentialsCiphertext)),
  buyouts: async(connection,params)=>{
    if(connection.marketplace!=='ozon' || !params.from || !params.to)throw new Error('Не задан период реализации Ozon.');
    const subscription=await sharedDataset<OzonSubscription>(connection,'subscription',{});
    if(!subscription.sync.stale && subscription.advancedAnalytics===false)throw new SyncRejected(403,'subscription');
    return getOzonBuyouts(decryptCredentials(connection.credentialsCiphertext),params.from,params.to);
  },
  snapshot: (connection, params) => {
    const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
    if (!params.from || !params.to) throw new Error('Не задан период выгрузки.');
    return connection.marketplace === 'ozon'
      ? getOzonSnapshot(credentials, params.from, params.to)
      : getWildberriesSnapshot(credentials, params.from, params.to, true, false);
  },
  finance: (connection, params) => {
    const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
    if (!params.from || !params.to) throw new Error('Не задан период выгрузки.');
    return connection.marketplace === 'ozon'
      ? getOzonFinanceReport(credentials, params.from, params.to)
      : getWildberriesFinanceReport(credentials.apiKey, params.from, params.to);
  },
  catalog: (connection) => loadProductsForImport(connection.marketplace as 'ozon' | 'wildberries', decryptCredentials(connection.credentialsCiphertext)),
};
