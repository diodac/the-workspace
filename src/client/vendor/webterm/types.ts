// Subset of webterm's public types needed by its standalone Kitty overlay.
export interface KittyOptions {
  anchor?: 'scrollback' | 'viewport';
  storageLimit?: number;
  storageBytes?: number;
  maxImagePixels?: number;
  zIndex?: number;
}
