import type { ClashiAPI } from '../shared/types';

declare global {
  interface Window {
    clashi: ClashiAPI;
  }
}

export {};
