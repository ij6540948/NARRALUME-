import { driver } from 'driver.js';
import 'driver.js/dist/driver.css';

import i18n from '@/i18n';

const SEEN = 'narralume.tour.seen';
export const tourSeen = () => window.localStorage.getItem(SEEN) === 'yes';

/** Guided walkthrough on first launch (re-runnable anytime from AccountMenu), localized via i18next. */
export function startTour() {
  window.localStorage.setItem(SEEN, 'yes');
  driver({
    showProgress: true,
    progressText: i18n.t('tour.progressText'),
    nextBtnText: i18n.t('tour.next'),
    prevBtnText: i18n.t('tour.prev'),
    doneBtnText: i18n.t('tour.done'),
    popoverClass: 'narralume-tour',
    steps: [
      {
        element: '[data-testid="home-prompt-input"]',
        popover: { title: i18n.t('tour.steps.prompt.title'), description: i18n.t('tour.steps.prompt.description') },
      },
      {
        element: '[data-tour="modes"]',
        popover: { title: i18n.t('tour.steps.modes.title'), description: i18n.t('tour.steps.modes.description') },
      },
      {
        element: '[data-testid="nav-viral"]',
        popover: { title: i18n.t('tour.steps.viral.title'), description: i18n.t('tour.steps.viral.description') },
      },
      {
        element: '[data-testid="nav-media"]',
        popover: { title: i18n.t('tour.steps.media.title'), description: i18n.t('tour.steps.media.description') },
      },
      {
        element: '[data-testid="nav-studio"]',
        popover: { title: i18n.t('tour.steps.studio.title'), description: i18n.t('tour.steps.studio.description') },
      },
      {
        element: '[data-testid="global-search"]',
        popover: { title: i18n.t('tour.steps.search.title'), description: i18n.t('tour.steps.search.description') },
      },
      {
        element: '[data-testid="top-bell"]',
        popover: { title: i18n.t('tour.steps.bell.title'), description: i18n.t('tour.steps.bell.description') },
      },
      {
        element: '[data-testid="nav-settings"]',
        popover: { title: i18n.t('tour.steps.settings.title'), description: i18n.t('tour.steps.settings.description') },
      },
    ],
  }).drive();
}
