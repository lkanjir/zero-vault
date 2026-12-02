import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';

import { routes } from './app.routes';
import {
  LucideArrowUpDown,
  LucideChevronDown,
  LucideChevronRight,
  LucideClock,
  LucideCloud,
  LucideDownload,
  LucideEye,
  LucideFileText,
  LucideFolder,
  LucideFolderOpen,
  LucideGalleryVerticalEnd,
  LucideLogOut,
  LucideMove,
  LucidePanelLeft,
  LucidePanelLeftClose,
  LucidePencil,
  LucidePlus,
  LucideRefreshCw,
  LucideSearch,
  LucideShare2,
  LucideSquarePen,
  LucideTrash2,
  LucideUpload,
  LucideUser,
  LucideUsers,
  LucideX,
  provideLucideIcons,
} from '@lucide/angular';
import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { AuthService } from './auth/auth-service';
import { authInterceptor } from './auth/auth-interceptor';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideAppInitializer(() => inject(AuthService).initialize()),
    provideRouter(routes),
    provideHttpClient(withXhr(), withInterceptors([authInterceptor])),
    provideLucideIcons(
      LucideSearch,
      LucidePlus,
      LucideUser,
      LucideUsers,
      LucideCloud,
      LucideShare2,
      LucidePanelLeft,
      LucidePanelLeftClose,
      LucideFileText,
      LucideDownload,
      LucideSquarePen,
      LucideMove,
      LucideFolderOpen,
      LucideArrowUpDown,
      LucideX,
      LucideFolder,
      LucideChevronRight,
      LucidePencil,
      LucideTrash2,
      LucideLogOut,
      LucideChevronDown,
      LucideGalleryVerticalEnd,
      LucideEye,
      LucideClock,
      LucideUpload,
      LucideRefreshCw,
    ),
  ],
};
