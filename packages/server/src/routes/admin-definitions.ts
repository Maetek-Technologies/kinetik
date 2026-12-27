import {
  type CheckoutWorkflow,
  type Product,
  type PublishDefinitionsInput,
  type PublishDefinitionsResult,
  type RuleSet,
  type SaveDefinitionOptions,
  validateProduct,
  validateRuleSet,
  validateWorkflow,
} from '@maetek/kinetik-core';
import type { ServerDependencies } from '../dependencies';
import { HttpError } from '../errors';
import type { KinetikApp } from '../http/app-types';
import { requireAdmin, requireAdminRead } from '../http/guards';
import {
  parseDefinitionOptionsObject,
  parsePositiveVersionParam,
  parseSaveDefinitionRequest,
  readJsonBody,
  stripClientAuditMetadata,
  success,
} from '../http/request-parsing';
import { isPlainRecord } from '../util';

/** Admin products, rulesets, workflows and atomic publish. */
export function registerDefinitionRoutes(app: KinetikApp, deps: ServerDependencies): void {
  // Admin endpoints
  app.post('/v1/admin/products', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readJsonBody(c);
    const { definitionBody, options } = parseSaveDefinitionRequest(c.req.header('If-Match'), body);
    const validated = validateProduct({ ...definitionBody, tenantId: auth.tenantId });
    const product = { ...validated, updatedAt: deps.now(), updatedBy: auth.userId };
    const saved = await deps.config.storage.saveProduct(auth.tenantId, product, options);
    c.header('ETag', `"${saved.version}"`);
    return c.json(success({ product: saved }), 201);
  });

  app.get('/v1/admin/products', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const activeOnly = c.req.query('activeOnly') === 'true';
    const products = await deps.config.storage.listProducts(auth.tenantId, { activeOnly });
    return c.json(success({ products }));
  });

  app.post('/v1/admin/rulesets', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readJsonBody(c);
    const { definitionBody, options } = parseSaveDefinitionRequest(c.req.header('If-Match'), body);
    const validated = validateRuleSet({ ...definitionBody, tenantId: auth.tenantId });
    const ruleSet = { ...validated, createdAt: deps.now(), createdBy: auth.userId };
    const saved = await deps.config.storage.saveRuleSet(auth.tenantId, ruleSet, options);
    c.header('ETag', `"${saved.version}"`);
    return c.json(success({ ruleSet: saved }), 201);
  });

  app.get('/v1/admin/rulesets', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const ruleSets = await deps.config.storage.listRuleSets(auth.tenantId);
    return c.json(success({ ruleSets }));
  });

  app.get('/v1/admin/rulesets/:ruleSetId/versions', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const ruleSetId = c.req.param('ruleSetId');
    const versions = await deps.config.storage.listRuleSetVersions(auth.tenantId, ruleSetId);
    if (versions.length === 0) {
      throw new HttpError(404, 'RULESET_NOT_FOUND', `RuleSet "${ruleSetId}" not found`);
    }
    return c.json(success({ versions }));
  });

  app.get('/v1/admin/rulesets/:ruleSetId/versions/:version', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const ruleSetId = c.req.param('ruleSetId');
    const version = parsePositiveVersionParam(c.req.param('version'));
    const ruleSet = await deps.config.storage.getRuleSetVersion(auth.tenantId, ruleSetId, version);
    if (!ruleSet) {
      throw new HttpError(
        404,
        'RULESET_NOT_FOUND',
        `RuleSet "${ruleSetId}" version ${version} not found`,
      );
    }
    c.header('ETag', `"${ruleSet.version}"`);
    return c.json(success({ ruleSet }));
  });

  app.post('/v1/admin/workflows', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readJsonBody(c);
    const { definitionBody, options } = parseSaveDefinitionRequest(c.req.header('If-Match'), body);
    const validated = validateWorkflow({ ...definitionBody, tenantId: auth.tenantId });
    const workflow = { ...validated, createdAt: deps.now(), createdBy: auth.userId };
    const saved = await deps.config.storage.saveWorkflow(auth.tenantId, workflow, options);
    c.header('ETag', `"${saved.version}"`);
    return c.json(success({ workflow: saved }), 201);
  });

  app.get('/v1/admin/workflows', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const workflows = await deps.config.storage.listWorkflows(auth.tenantId);
    return c.json(success({ workflows }));
  });

  app.get('/v1/admin/workflows/:workflowId/versions', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const workflowId = c.req.param('workflowId');
    const versions = await deps.config.storage.listWorkflowVersions(auth.tenantId, workflowId);
    if (versions.length === 0) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', `Workflow "${workflowId}" not found`);
    }
    return c.json(success({ versions }));
  });

  app.get('/v1/admin/workflows/:workflowId/versions/:version', async (c) => {
    const auth = c.get('auth');
    requireAdminRead(auth);
    const workflowId = c.req.param('workflowId');
    const version = parsePositiveVersionParam(c.req.param('version'));
    const workflow = await deps.config.storage.getWorkflowVersion(
      auth.tenantId,
      workflowId,
      version,
    );
    if (!workflow) {
      throw new HttpError(
        404,
        'WORKFLOW_NOT_FOUND',
        `Workflow "${workflowId}" version ${version} not found`,
      );
    }
    c.header('ETag', `"${workflow.version}"`);
    return c.json(success({ workflow }));
  });

  app.post('/v1/admin/definitions/publish', async (c) => {
    const auth = c.get('auth');
    requireAdmin(auth);
    const body = await readJsonBody(c);
    const nowIso = deps.now();

    const publishProducts: Array<{ product: Product; options?: SaveDefinitionOptions }> = [];
    if (body.products !== undefined) {
      if (!Array.isArray(body.products)) {
        throw new HttpError(400, 'VALIDATION_ERROR', 'products must be an array');
      }
      for (let i = 0; i < body.products.length; i += 1) {
        const entry = body.products[i];
        if (!isPlainRecord(entry) || !isPlainRecord(entry.product)) {
          throw new HttpError(
            400,
            'VALIDATION_ERROR',
            `products[${i}] must be an object with a product object`,
          );
        }
        const options = parseDefinitionOptionsObject(entry.options, `products[${i}].options`);
        const validated = validateProduct({
          ...stripClientAuditMetadata(entry.product),
          tenantId: auth.tenantId,
        });
        publishProducts.push({
          product: { ...validated, updatedAt: nowIso, updatedBy: auth.userId },
          ...(options ? { options } : {}),
        });
      }
    }

    let publishRuleSet: { ruleSet: RuleSet; options?: SaveDefinitionOptions } | undefined;
    if (body.ruleSet !== undefined) {
      if (!isPlainRecord(body.ruleSet) || !isPlainRecord(body.ruleSet.ruleSet)) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'ruleSet must be an object with a ruleSet object',
        );
      }
      const options = parseDefinitionOptionsObject(body.ruleSet.options, 'ruleSet.options');
      const validated = validateRuleSet({
        ...stripClientAuditMetadata(body.ruleSet.ruleSet),
        tenantId: auth.tenantId,
      });
      publishRuleSet = {
        ruleSet: { ...validated, createdAt: nowIso, createdBy: auth.userId },
        ...(options ? { options } : {}),
      };
    }

    let publishWorkflow:
      | { workflow: CheckoutWorkflow; options?: SaveDefinitionOptions }
      | undefined;
    if (body.workflow !== undefined) {
      if (!isPlainRecord(body.workflow) || !isPlainRecord(body.workflow.workflow)) {
        throw new HttpError(
          400,
          'VALIDATION_ERROR',
          'workflow must be an object with a workflow object',
        );
      }
      const options = parseDefinitionOptionsObject(body.workflow.options, 'workflow.options');
      const validated = validateWorkflow({
        ...stripClientAuditMetadata(body.workflow.workflow),
        tenantId: auth.tenantId,
      });
      publishWorkflow = {
        workflow: { ...validated, createdAt: nowIso, createdBy: auth.userId },
        ...(options ? { options } : {}),
      };
    }

    const publishInput: PublishDefinitionsInput = {
      products: publishProducts,
      ...(publishRuleSet ? { ruleSet: publishRuleSet } : {}),
      ...(publishWorkflow ? { workflow: publishWorkflow } : {}),
    };

    const result: PublishDefinitionsResult = deps.config.storage.publishDefinitions
      ? await deps.config.storage.publishDefinitions(auth.tenantId, publishInput)
      : await deps.catalog.publishDefinitionsSequentially(auth.tenantId, publishInput);

    return c.json(success(result), 200);
  });
}
