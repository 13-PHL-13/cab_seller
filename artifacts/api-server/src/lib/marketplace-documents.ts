import { providerFetch } from './sync-context';

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const origin = 'https://api-seller.ozon.ru';

export async function loadOzonProductDocuments(credentials: { clientId: string; apiKey: string }) {
  async function request(path: string, page: number) {
    const response = await providerFetch(origin + path, {
      method: 'POST', headers: { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page, page_size: 100 }),
    });
    if (!response.ok) throw new Error(`Ozon вернул HTTP ${response.status}.`);
    return record(record(await response.json()).result);
  }
  async function getList(path: string, key: string) {
    const rows: Json[] = [];
    for (let page = 1; page <= 100; page++) {
      const result = await request(path, page);
      const list = result[key];
      if (!Array.isArray(list)) throw new Error('Ozon вернул неизвестный формат списка.');
      rows.push(...list.map(record));
      if (list.length < 100 || typeof result.page_count === 'number' && page >= result.page_count ||
          typeof result.total === 'number' && rows.length >= result.total) return rows;
    }
    throw new Error('Ozon не вернул все страницы списка.');
  }
  const [certificates, brands] = await Promise.allSettled([
    getList('/v1/product/certificate/list', 'certificates'),
    getList('/v1/brand/company-certification/list', 'brand_certification'),
  ]);
  return {
    certificates: certificates.status === 'fulfilled' ? certificates.value.map(row => ({
      id: text(row.certificate_id), name: text(row.certificate_name), number: text(row.certificate_number),
      type: text(row.type_code), status: text(row.status_code), issued: text(row.issue_date), expires: text(row.expire_date),
      count: typeof row.products_count === 'number' ? row.products_count : null,
      reason: text(row.verification_comment || row.rejection_reason_code),
    })) : null,
    brands: brands.status === 'fulfilled' ? brands.value.map(row => ({
      name: text(row.brand_name), required: row.has_certificate === false ? true : row.has_certificate === true ? false : null,
    })) : null,
    certificateError: certificates.status === 'rejected' && certificates.reason instanceof Error ? certificates.reason.message : null,
    brandError: brands.status === 'rejected' && brands.reason instanceof Error ? brands.reason.message : null,
  };
}
