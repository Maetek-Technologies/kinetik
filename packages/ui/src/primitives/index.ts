import { KinetikTargetProvider } from '../target-provider';
import { KinetikAction, type KinetikActionProps } from './action';
import {
  KinetikDataGrid,
  type KinetikDataGridColumn,
  type KinetikDataGridProps,
  type KinetikDataGridSwipeAction,
} from './data-grid';
import { KinetikPage, type KinetikPageProps } from './page';
import { KinetikSheet, type KinetikSheetProps } from './sheet';
import {
  type KinetikBannerStatus,
  KinetikStatusBanner,
  type KinetikStatusBannerProps,
} from './status-banner';

export {
  KinetikAction,
  KinetikDataGrid,
  KinetikPage,
  KinetikSheet,
  KinetikStatusBanner,
  type KinetikActionProps,
  type KinetikBannerStatus,
  type KinetikDataGridColumn,
  type KinetikDataGridProps,
  type KinetikDataGridSwipeAction,
  type KinetikPageProps,
  type KinetikSheetProps,
  type KinetikStatusBannerProps,
};

/** Unified adaptive UI namespace for Kinetik Web, Desktop, and Mobile targets. */
export const Kinetik = {
  TargetProvider: KinetikTargetProvider,
  Page: KinetikPage,
  DataGrid: KinetikDataGrid,
  Action: KinetikAction,
  Sheet: KinetikSheet,
  StatusBanner: KinetikStatusBanner,
} as const;
