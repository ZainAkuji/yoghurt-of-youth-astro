import { persistentMap } from "@nanostores/persistent";
import { atom } from "nanostores";
import { BASKET_ENABLED, unpackBasket } from "../../lib/packs";

// Quantities count packs for pack IDs, or individual bottles for older SKU entries.
// persistentMap automatically syncs this to localStorage under the "yoy_cart:" prefix
// and keeps every page/island in sync.
export type Cart = Record<string, string>;

export const cart = BASKET_ENABLED ? persistentMap<Cart>("yoy_cart:", {}) : atom<Cart>({});

// --- helpers ---

export function getQty(id: string): number {
  return Number(cart.get()[id] || 0);
}

export function setQty(id: string, n: number) {
  const next = { ...cart.get() };
  if (n <= 0) delete next[id];
  else next[id] = String(n);
  cart.set(next);
}

export function addQty(id: string, delta: number) {
  setQty(id, getQty(id) + delta);
}

export function clearCart() {
  cart.set({});
}

// The header badge always counts bottles, including mixed packs.
export function totalCount(c: Cart): number {
  return Object.values(unpackBasket(c).bottles).reduce((sum, qty) => sum + qty, 0);
}

// Signal to open the basket drawer (used by the header to open the drawer
// on the shop page without a full navigation).
export const drawerOpen = atom(false);

export function openDrawer() {
  drawerOpen.set(true);
}