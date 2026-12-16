import swaggerUi from 'swagger-ui-express';
import { openapi } from './openapi.js';

export function mountDocs(router) {
  router.get('/openapi.json', (_req, res) => res.json(openapi));
  router.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'FinCore API' }));
}
