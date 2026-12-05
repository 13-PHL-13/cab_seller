import { request } from 'node:https';
import { providerTransportFailure } from './sync-context';

let recent: { expiresAt: number; result: Promise<string> } | undefined;

export function describeOzonConnectivity(): Promise<string> {
  if (recent && recent.expiresAt > Date.now()) return recent.result;

  const result = new Promise<string>(resolve => {
    const started = performance.now();
    const timings: string[] = [];
    let previous = started;
    let stage = 'DNS';
    const measured = (next: string) => {
      const now = performance.now();
      timings.push(stage + ' ' + Math.round(now - previous) + ' мс');
      previous = now;
      stage = next;
    };
    const describe = () => 'Контроль Seller API · ' + timings.join(' · ');
    const check = request('https://api-seller.ozon.ru/', {
      method: 'HEAD',
      agent: false,
      signal: AbortSignal.timeout(7000),
    }, response => {
      measured('Ответ получен');
      response.resume();
      resolve(describe() + ' · HTTP ' + response.statusCode + '.');
    });
    check.once('socket', socket => {
      socket.once('lookup', error => { if (!error) measured('TCP'); });
      socket.once('connect', () => measured('TLS'));
      socket.once('secureConnect', () => measured('HTTP'));
    });
    check.once('error', error => {
      const time = Math.round(performance.now() - previous);
      timings.push(stage + ' ' + time + ' мс · ' +
        (error.name === 'AbortError' ? 'истекло время контроля' : providerTransportFailure(error)));
      resolve(describe() + '.');
    });
    check.end();
  }).catch(() => 'Проверка доступности Seller API временно недоступна.');
  recent = { expiresAt: Date.now() + 10 * 60_000, result };
  return result;
}
