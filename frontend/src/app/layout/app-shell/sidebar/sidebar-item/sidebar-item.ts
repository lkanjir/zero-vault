import { Component, input, output } from '@angular/core';
import { Icon } from '../../../../shared/icon/icon';
import { AppIconName } from '../../../../shared/icon/icon.types';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-sidebar-item',
  imports: [Icon, RouterLink, RouterLinkActive],
  templateUrl: './sidebar-item.html',
})
export class SidebarItem {
  readonly sidebarOpen = input.required<boolean>();
  readonly iconName = input.required<AppIconName>();
  readonly text = input.required<string>();
  readonly link = input<string | null>(null);
  readonly badgeCount = input<number>(0);
  readonly actionTriggered = output<void>();
}
