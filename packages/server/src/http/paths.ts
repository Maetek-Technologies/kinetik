/** Webhooks are authenticated by their signature instead of auth.verifyRequest. */
export const PAYMENT_WEBHOOK_PATH = '/v1/webhooks/payments';

/** Stateless anonymous price estimates when `config.publicEstimates !== false`. */
export const PUBLIC_ESTIMATE_PATH = '/v1/quotes/estimate';

export const HEALTH_PATH = '/v1/health';

export const HEALTH_LIVE_PATH = '/v1/health/live';

export const PUBLIC_CATALOG_PRODUCT_PREFIX = '/v1/catalog/products/';
