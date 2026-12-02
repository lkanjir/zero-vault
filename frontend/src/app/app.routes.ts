import { Routes } from '@angular/router';
import { AppShell } from './layout/app-shell/app-shell';
import { DriveRoutes } from './features/drive/drive.routes';

export const routes: Routes = [
  {
    path: '',
    component: AppShell,
    children: [
      {
        path: 'drive',
        children: DriveRoutes,
      },
      {
        path: 'shared-with-me',
        loadComponent: () =>
          import('./features/shared-files/shared-with-me-files').then(
            (module) => module.SharedWithMeFiles,
          ),
      },
      {
        path: 'shared-by-me',
        loadComponent: () =>
          import('./features/shared-files/shared-by-me-files').then(
            (module) => module.SharedByMeFiles,
          ),
      },
      {
        path: 'share/with-me',
        redirectTo: 'shared-with-me',
      },
      {
        path: 'share/by-me',
        redirectTo: 'shared-by-me',
      },
      {
        path: 'share',
        pathMatch: 'full',
        redirectTo: 'shared-with-me',
      },
      {
        path: 'audit',
        loadChildren: () =>
          import('./features/audit/audit.routes').then((module) => module.AuditRoutes),
      },
      {
        path: '',
        pathMatch: 'full',
        redirectTo: 'drive',
      },
      {
        path: '**',
        redirectTo: 'drive',
      },
    ],
  },
];
