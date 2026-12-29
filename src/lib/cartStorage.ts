// Almacenamiento del carrito separado por cuenta (invitado vs. cada cliente).
// Sin dependencias de React para poder probarlo de forma aislada.

export interface StoredCartItem {
  productId: number;
  commerceId: number;
  name: string;
  price: string;
  quantity: number;
  image?: string;
  commerceName?: string;
  unitType?: string;
}

export const CART_STORAGE_PREFIX = "cart:v2:";

export function cartStorageKey(customerId: number | null | undefined): string {
  return `${CART_STORAGE_PREFIX}${customerId != null ? `customer:${customerId}` : "guest"}`;
}

export function parseStoredCart(raw: string | null | undefined): StoredCartItem[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is StoredCartItem => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Partial<StoredCartItem>;
      return typeof candidate.productId === "number"
        && typeof candidate.commerceId === "number"
        && typeof candidate.quantity === "number"
        && Number.isFinite(candidate.quantity)
        && candidate.quantity > 0
        && typeof candidate.price === "string"
        && typeof candidate.name === "string";
    });
  } catch {
    return [];
  }
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readCart(storage: StorageLike, customerId: number | null | undefined): StoredCartItem[] {
  const key = cartStorageKey(customerId);
  const current = parseStoredCart(storage.getItem(key));
  if (current.length > 0 || customerId != null) return current;

  // Migración única del carrito legado "cart" al carrito de invitado (nunca al de una cuenta).
  const legacy = parseStoredCart(storage.getItem(key) ?? storage.getItem("cart"));
  if (legacy.length > 0) {
    storage.setItem(key, JSON.stringify(legacy));
    storage.removeItem("cart");
  }
  return legacy;
}

export function writeCart(storage: StorageLike, customerId: number | null | undefined, items: StoredCartItem[]) {
  const key = cartStorageKey(customerId);
  if (items.length === 0) storage.removeItem(key);
  else storage.setItem(key, JSON.stringify(items));
}
