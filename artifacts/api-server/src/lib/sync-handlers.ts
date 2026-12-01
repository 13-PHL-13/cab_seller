import { decryptCredentials } from './marketplace-credentials';
import { getOzonSnapshot, getWildberriesFunnelDay, getWildberriesFunnelWeek, getWildberriesSnapshot } from './marketplace-data';
import { getOzonFinanceReport } from './marketplace-finance-ozon';
import { getWildberriesFinanceReport } from './marketplace-finance';
import { loadOzonCatalogPrices, loadProductsForImport, loadWbCatalogPrices } from './marketplace-catalog';
import { sharedDataset,type startMarketplaceSync } from './marketplace-sync';
import {getOzonSubscription,type OzonSubscription} from './ozon-subscription';
import {SyncRejected} from './sync-context';
import { getOzonBuyouts } from './ozon-buyouts';
import { loadMarketplaceOrders, loadWbOrderFeed } from './marketplace-orders';
import { loadActionProducts, loadCampaignDetails, loadMarketing, loadOzonSearchTerms, loadWbSearchTerms } from './marketplace-promotion';
import { loadAttention } from './marketplace-attention';
import { loadOzonProductDocuments } from './marketplace-documents';
import { loadOzonGeneratedReport } from './ozon-generated-reports';

const ozonReport = (kind: 'placement' | 'buyer-price') =>
  (connection: Parameters<typeof loadOzonGeneratedReport>[0], params: { from?: string; to?: string }) => {
    if (connection.marketplace !== 'ozon' || !params.from || !params.to) throw new Error('Ozon: не задан период отчёта.');
    return loadOzonGeneratedReport(connection, kind, params.from, params.to);
  };

export const syncHandlers: Parameters<typeof startMarketplaceSync>[0] = {
  'wb-funnel-day': (connection, params) => {
    if (connection.marketplace !== 'wildberries' || !params.from || params.from !== params.to) throw new Error('ВБ: не задан день воронки.');
    return getWildberriesFunnelDay(decryptCredentials(connection.credentialsCiphertext), params.from);
  },
  'wb-funnel-week': (connection, params) => {
    if (connection.marketplace !== 'wildberries' || !params.from || !params.to) throw new Error('ВБ: не задана неделя воронки.');
    return getWildberriesFunnelWeek(decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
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
  'catalog-prices': async connection => {
    if (connection.marketplace === 'wildberries') return { rows: await loadWbCatalogPrices(decryptCredentials(connection.credentialsCiphertext)) };
    if (connection.marketplace !== 'ozon') throw new Error('Неизвестная площадка.');
    return { rows: await loadOzonCatalogPrices(decryptCredentials(connection.credentialsCiphertext)) };
  },
  'action-products': (connection, params) => {
    if (!params.actionId || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Не выбрана акция.');
    return loadActionProducts(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.actionId);
  },
  promotion: (connection, params) => {
    if (!params.from || !params.to) throw new Error('Не задан период продвижения.');
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Неизвестная площадка.');
    return loadMarketing(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
  },
  'campaign-details': (connection, params) => {
    if (!params.campaignId || (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries')) throw new Error('Не выбрана кампания.');
    return loadCampaignDetails(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.campaignId, params.campaignMode, params.strategy);
  },
  'search-terms': (connection, { from, to, sku }) => {
    if (!from || !to) throw new Error('Не задан период поисковых запросов.');
    const credentials = decryptCredentials(connection.credentialsCiphertext) as Parameters<typeof loadOzonSearchTerms>[0];
    if (connection.marketplace === 'wildberries') return loadWbSearchTerms(credentials.apiKey, from, to);
    if (connection.marketplace === 'ozon' && sku) return loadOzonSearchTerms(credentials, sku, from, to);
    throw new Error('Не выбран товар для отчёта Ozon.');
  },
  orders: (connection, params) => {
    if (!params.from || !params.to) throw new Error('Не задан период заказов.');
    if (connection.marketplace !== 'ozon' && connection.marketplace !== 'wildberries') throw new Error('Неизвестная площадка.');
    return loadMarketplaceOrders(connection.marketplace, decryptCredentials(connection.credentialsCiphertext), params.from, params.to);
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
