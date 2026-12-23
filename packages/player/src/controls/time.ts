import type { Control } from '../control';
import { BaseControl } from './base';
import { CurrentTimeControl } from './currentTime';
import { DurationControl } from './duration';

export class TimeControl extends BaseControl {
  id = 'time';
  placement: Control['placement'] = { v: 'bottom', h: 'left' };

  protected build(): HTMLElement {
    const core = this.core;

    const delimiter = document.createElement('span');
    delimiter.className = 'op-controls__time-delimiter';

    const container = document.createElement('span');
    container.className = 'op-controls-time';

    const currentTime = new CurrentTimeControl();
    const duration = new DurationControl();
    this.dispose.add(() => currentTime.destroy());
    this.dispose.add(() => duration.destroy());

    container.appendChild(currentTime.create(core));
    container.appendChild(delimiter);
    container.appendChild(duration.create(core));

    return container;
  }
}

export default function createTimeControl(placement?: Control['placement']): Control {
  const ctrl = new TimeControl();
  if (placement) ctrl.placement = placement;
  return ctrl;
}
