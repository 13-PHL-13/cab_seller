import app from "./app";
import { logger } from "./lib/logger";
import { ensureCollaborationSchema } from './lib/collaboration-schema';
import { ensureCommerceSchema } from './routes/commerce';
import { ensureMarketplaceSyncSchema, startMarketplaceSync } from './lib/marketplace-sync';
import { syncHandlers } from './lib/sync-handlers';
import { ensureStoreCatalogSchema } from './lib/store-catalog';
import { ensureGeneratedReportsSchema } from './lib/ozon-generated-reports';
import { ensureSupportSchema, purgeExpiredSupportScreenshots } from './lib/support-store';
import { startWbPhotoTests } from './lib/wb-photo-tests';
import { startCampaignSchedules } from './lib/campaign-schedule';
import { ensureWbReviewReplySchema, startWbReviewReplies } from './lib/wb-review-replies';
import { ensureOzonReviewReplySchema, startOzonReviewReplies } from './lib/ozon-review-replies';
import { startSellerNotificationEmail } from './lib/seller-notifications';

const workerOnly = process.argv.includes('--marketplace-worker');
const rawPort = process.env["PORT"];

if (!workerOnly && !rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (!workerOnly && (Number.isNaN(port) || port <= 0)) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

await ensureCollaborationSchema();
await ensureCommerceSchema();
await ensureMarketplaceSyncSchema();
await ensureStoreCatalogSchema();
await ensureGeneratedReportsSchema();
await ensureWbReviewReplySchema();
await ensureOzonReviewReplySchema();
if (workerOnly || process.env.MARKETPLACE_SYNC_EXTERNAL !== '1') {
  const stopMarketplaceSync = startMarketplaceSync(syncHandlers, workerOnly);
  process.once('SIGTERM', stopMarketplaceSync);
  process.once('SIGTERM', startWbPhotoTests());
  process.once('SIGTERM', startCampaignSchedules('ozon'));
  process.once('SIGTERM', startCampaignSchedules('wildberries'));
  process.once('SIGTERM', startWbReviewReplies());
  process.once('SIGTERM', startOzonReviewReplies());
  process.once('SIGTERM', startSellerNotificationEmail());
}

if (workerOnly) logger.info('Marketplace background worker started');
else {
  await ensureSupportSchema();
  const purge = () => void purgeExpiredSupportScreenshots().catch(() => logger.warn('Expired support screenshots cleanup failed'));
  purge();
  setInterval(purge, 60 * 60_000).unref();
  app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }

    logger.info({ port }, "Server listening");
  });
}
