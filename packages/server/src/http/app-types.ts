import type { Context, Hono } from 'hono';
import type { KinetikAuthContext } from '../types';

export type AppVariables = {
  auth: KinetikAuthContext;
  /** Set when an anonymous caller reads the catalog under `publicCatalog`. */
  publicCatalog?: boolean;
};

export type AppContext = Context<{ Variables: AppVariables }>;

export type KinetikApp = Hono<{ Variables: AppVariables }>;
