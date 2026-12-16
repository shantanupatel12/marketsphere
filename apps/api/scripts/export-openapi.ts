// Writes docs/openapi.json and a Postman v2.1 collection generated from the same OpenAPI object,
// so the two can never drift from the code-defined contract.
import fs from 'node:fs';
import { openapi } from '../src/docs/openapi.js';

const root = new URL('../../../docs/', import.meta.url);
fs.writeFileSync(new URL('openapi.json', root), JSON.stringify(openapi, null, 2));

const items: any[] = [];
for (const [path, ops] of Object.entries<any>(openapi.paths)) {
  for (const [method, op] of Object.entries<any>(ops)) {
    const url = path.replace(/\{(\w+)\}/g, ':$1');
    const needsKey = (op.parameters || []).some((p: any) => p.name === 'Idempotency-Key' || p.$ref?.includes('Idempotency'));
    items.push({
      name: `${method.toUpperCase()} ${path}`,
      request: {
        method: method.toUpperCase(),
        header: [{ key: 'Content-Type', value: 'application/json' }, ...(needsKey ? [{ key: 'Idempotency-Key', value: '{{$guid}}' }] : [])],
        url: { raw: `{{baseUrl}}/api/v1${url}`, host: ['{{baseUrl}}'], path: ['api', 'v1', ...url.split('/').filter(Boolean)] },
        ...(op.requestBody ? { body: { mode: 'raw', raw: '{}' } } : {}),
        description: op.summary || '',
      },
    });
  }
}
const collection = {
  info: { name: 'FinCore API (generated from OpenAPI)', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
  variable: [{ key: 'baseUrl', value: 'http://localhost:4000' }, { key: 'accessToken', value: '' }],
  item: items,
};
fs.writeFileSync(new URL('postman_collection.json', root), JSON.stringify(collection, null, 2));
console.log(`Exported ${Object.keys(openapi.paths).length} paths, ${items.length} operations`);
